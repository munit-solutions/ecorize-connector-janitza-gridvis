import { createEcorizeClient } from "../ecorize/client.js";
import { createGridvisClient } from "../gridvis/client.js";
import {
  postConnectorMappingsByIdErrors,
  postConnectorMappingsByIdValues,
} from "../ecorize/sdk/sdk.gen.js";
import type { PostConnectorHeartbeatResponses } from "../ecorize/sdk/types.gen.js";
import { fetchHistvalues } from "../gridvis/fetchHistvalues.js";
import { gridvisAddress } from "../gridvis/ids.js";
import type { Job } from "../scheduler.js";
import { RequestError } from "../util/withErrorReporting.js";
import { failureMessage } from "../util/failure-message.js";
import type { Logger } from "pino";

type Mapping = PostConnectorHeartbeatResponses[200]["mappings"][number];

// GridVis doesn't seem to have any limit here, so we impose a limit ourselves.
// 10k values is a reasonable limit - that's 2.7h on per-second values, and 104 days on a 15min value.
const MAX_VALUES_PER_WINDOW = 10_000;

// A cap so we have some form of control not to overwhelm the GridVis instance.
const MAX_WINDOWS_PER_RUN = 12;

// The time we give GridVis to have all values in sync and in order.
const EXPECTED_RECORDING_DELAY_IN_SECONDS = 24 * 60 * 60; // One day.

// How long after its time GridVis may still record a value, like the values of a device it reads out after a while
// without a connection to it.
const LATE_VALUES_MS = 7 * 24 * 60 * 60 * 1000;

// Consecutive intervals in GridVis can overlap, and we saw it often overlap by just a few milliseconds, so we added this. Larger overlaps are rejected.
const MAX_CLAMPED_OVERLAP_MS = 500;

const reportFailure = async (
  ecorize: ReturnType<typeof createEcorizeClient>,
  logger: Logger,
  signal: AbortSignal,
  mapping: Mapping,
  status: "error_not_found" | "error_rejected" | "error_other",
  // What went wrong, shown to the user as it is.
  message: string,
) => {
  try {
    await postConnectorMappingsByIdErrors({
      client: ecorize,
      throwOnError: true,
      signal: AbortSignal.timeout(10_000),
      path: { id: mapping.id },
      body: { revision: mapping.revision, status, message },
    });
  } catch (reportError: unknown) {
    if (!signal.aborted)
      logger.error(
        { err: reportError, status },
        "Mapping failure could not be reported",
      );
  }
};

/**
 * The intervals as the mapping takes them, with the kind they are: as they are, or as points for a mapping of points. A
 * point is the value GridVis has for the interval ending at its time, like a meter reading.
 */
const asTakenBy = (
  { temporalType }: Mapping,
  intervals: { startTime: string; endTime: string; value: number }[],
) =>
  temporalType === "point"
    ? {
        temporalType,
        values: intervals.map(({ endTime, value }) => ({
          time: endTime,
          value,
        })),
      }
    : { temporalType, values: intervals };

/**
 * Where to continue fetching a mapping: from the start the user chose, from the end of its newest value, or from the end
 * of the windows checked, but at most from a week before they were checked, so a value GridVis records late is still
 * fetched. A connector that stood still, or a mapping that failed until a user retried it, checks that week again too.
 *
 * ecorize applied nearly the same rule for connectors before version 2, but after a window with values it continued
 * from the newest value even when the window ended more than a week before it was checked. It checked the rest of that
 * window once more, which only finds values GridVis recorded more than a week late.
 */
export function fetchStart({
  requestedFrom,
  checkedUntil,
  newestValueAt,
  lastSyncedAt,
}: Mapping) {
  return new Date(
    Math.max(
      Date.parse(requestedFrom),
      newestValueAt === null ? -Infinity : Date.parse(newestValueAt),
      checkedUntil === null || lastSyncedAt === null
        ? -Infinity
        : Math.min(
            Date.parse(checkedUntil),
            Date.parse(lastSyncedAt) - LATE_VALUES_MS,
          ),
    ),
  );
}

export const ingestMapping = ({ mapping }: { mapping: Mapping }): Job => {
  const address = gridvisAddress(mapping);
  return {
    key: `mapping:${mapping.id}`,
    bindings: {
      ...(address ?? {
        deviceId: mapping.deviceId,
        channelId: mapping.channelId,
      }),
      revision: mapping.revision,
    },
    run: async (logger, signal) => {
      const ecorize = createEcorizeClient(signal, logger);
      const gridvis = createGridvisClient(signal, logger);

      // ecorize only lets users map channels of the connector's inventory, so these are ids the connector gave.
      if (!address) {
        logger.error("The mapping's ids aren't ones of a GridVis value");
        await reportFailure(
          ecorize,
          logger,
          signal,
          mapping,
          "error_not_found",
          `The ids of the mapping aren't ones of a GridVis value this connector gave: device ${mapping.deviceId}, channel ${mapping.channelId}`,
        );
        return;
      }

      // Everything is fetched up to this horizon, not up to the present.
      const now =
        new Date().getTime() - EXPECTED_RECORDING_DELAY_IN_SECONDS * 1000;

      let from = fetchStart(mapping);
      let windows = 0;

      // Skip early if new values are not expected or even possible.
      if (from.getTime() + address.timebase * 1000 > now) {
        logger.debug(
          { fetchFrom: from.toISOString(), timebase: address.timebase },
          "No interval can have completed since the last sync, skipping",
        );
        return;
      }

      while (from.getTime() < now && windows < MAX_WINDOWS_PER_RUN) {
        const to = new Date(
          Math.min(
            now,
            from.getTime() + MAX_VALUES_PER_WINDOW * address.timebase * 1000,
          ),
        );
        const hasCaughtUp = to.getTime() === now;

        let values: Awaited<ReturnType<typeof fetchHistvalues>>;
        try {
          values = await fetchHistvalues(
            { client: gridvis, timeoutMs: 5_000 },
            address,
            { from, to },
          );
        } catch (error: unknown) {
          if (signal.aborted) throw error;

          // GridVis returns 404 if the project-name, device-id, value or type of the address are invalid.
          // A timebase other than the known ones will return 204 - no content.
          await reportFailure(
            ecorize,
            logger,
            signal,
            mapping,
            error instanceof RequestError && error.status === 404
              ? "error_not_found"
              : "error_other",
            failureMessage(error),
          );

          throw error;
        }

        logger.debug(
          {
            from: from.toISOString(),
            to: to.toISOString(),
            valueCount: values.length,
          },
          "Mapping window fetched",
        );

        let previous: (typeof values)[number] | undefined;
        let ingested: number;
        let ignored: boolean;
        try {
          ({
            data: { ingested, ignored },
          } = await postConnectorMappingsByIdValues({
            client: ecorize,
            throwOnError: true,
            signal: AbortSignal.timeout(10_000),
            path: { id: mapping.id },
            body: {
              // So ecorize ignores the values once someone changed the mapping while they were fetched.
              revision: mapping.revision,
              window: { from: from.toISOString(), to: to.toISOString() },
              status: hasCaughtUp ? "in_sync" : "catching_up",
              ...asTakenBy(
                mapping,
                values.flatMap((current) => {
                  const { startTime, endTime, value } = current;

                  // A value ending just after `from` repeats one ecorize stored already, like the second copy of an interval GridVis recorded twice. The next value ends at least a timebase (min 1s) later.
                  if (
                    endTime.getTime() <=
                    from.getTime() + MAX_CLAMPED_OVERLAP_MS
                  )
                    return [];

                  // Skip records with the same value and boundaries just a few milliseconds apart.
                  if (
                    previous?.value === value &&
                    Math.abs(
                      startTime.getTime() - previous.startTime.getTime(),
                    ) <= MAX_CLAMPED_OVERLAP_MS &&
                    Math.abs(endTime.getTime() - previous.endTime.getTime()) <=
                      MAX_CLAMPED_OVERLAP_MS
                  )
                    return [];

                  // `from` is never before the end of what ecorize stored: it is where ecorize left off, where the previous window's last value ended, or the end of an empty window.
                  const previousEnd = previous?.endTime ?? from;
                  const overlapMs = previousEnd.getTime() - startTime.getTime();
                  const clampedStart =
                    overlapMs > 0 && overlapMs <= MAX_CLAMPED_OVERLAP_MS
                      ? previousEnd
                      : startTime;

                  if (clampedStart >= endTime) return [];

                  previous = current;
                  return [
                    {
                      startTime: clampedStart.toISOString(),
                      endTime: endTime.toISOString(),
                      value,
                    },
                  ];
                }),
              ),
            },
          }));
        } catch (error: unknown) {
          if (signal.aborted) throw error;

          logger.error(
            {
              from: from.toISOString(),
              to: to.toISOString(),
              valueCount: values.length,
            },
            "Failed trying to send the fetched window to ecorize",
          );

          // ecorize rejected the window: its values collide with values it has, or it can't take them, which its message
          // tells. Sending the same window again won't change that.
          if (
            error instanceof RequestError &&
            (error.status === 409 || error.status === 400)
          )
            await reportFailure(
              ecorize,
              logger,
              signal,
              mapping,
              "error_rejected",
              failureMessage(error),
            );

          throw error;
        }

        logger.info(
          {
            from: from.toISOString(),
            to: to.toISOString(),
            // What GridVis returned, so a window without values tells GridVis having none from ecorize ignoring them.
            valueCount: values.length,
            ingested,
          },
          "Mapping ingested",
        );

        // A user changed the mapping since its revision, so ecorize ignores its windows: the next heartbeat hands it
        // out as it is now.
        if (ignored) {
          logger.info(
            { from: from.toISOString(), to: to.toISOString() },
            "Mapping changed meanwhile, ecorize ignored the window",
          );
          break;
        }

        if (hasCaughtUp) break;

        // Continue where the last value ended, like fetchStart does for the next run, but always move on.
        from = previous && previous.endTime > from ? previous.endTime : to;
        windows += 1;
      }
    },
  };
};
