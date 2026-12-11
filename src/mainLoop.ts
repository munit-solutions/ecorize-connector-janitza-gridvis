import pino from "pino";
import { isatty } from "node:tty";
import { heartbeat as ecorizeHeartbeat } from "./ecorize/heartbeat.js";
import { heartbeat as gridvisHeartbeat } from "./gridvis/heartbeat.js";
import { createEcorizeClient } from "./ecorize/client.js";
import { createGridvisClient } from "./gridvis/client.js";
import { parseSeconds } from "./util/validation.js";
import { CONNECTOR_NAME, CONNECTOR_VERSION } from "./version.js";
import { RequestError } from "./util/withErrorReporting.js";
import { failureMessage } from "./util/failure-message.js";
import { ingestMapping } from "./jobs/ingest-mapping.js";
import { createScheduler, type Job } from "./scheduler.js";
import { refreshInventory as refreshInventoryJob } from "./jobs/refresh-inventory.js";

const MAX_CONCURRENT_JOBS = 1;

// The source system the connector reads, as ecorize shows it.
const GRIDVIS_NAME = "Janitza GridVis";

const abortController = new AbortController();

const logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  ...(process.env.LOG_FORMAT !== "json" && {
    transport: {
      target: "pino-pretty",
      options: {
        // pino-pretty always colours on Windows, even when the output goes to a
        // file, like the logs of the Windows service. NO_COLOR follows
        // https://no-color.org, FORCE_COLOR follows Node.js.
        colorize:
          !process.env.NO_COLOR &&
          (process.env.FORCE_COLOR === undefined
            ? isatty(1)
            : ["", "1", "2", "3", "true"].includes(process.env.FORCE_COLOR)),
        translateTime: "SYS:yyyy-mm-dd HH:MM:ss o",
        ignore: "pid,hostname",
        singleLine: true,
      },
    },
  }),
});

const scheduler = createScheduler({
  logger,
  signal: abortController.signal,
  concurrency: MAX_CONCURRENT_JOBS,
});

export async function stopMainLoop() {
  abortController.abort();

  await scheduler.drained();

  logger.info("Connector stopped");
}

export function startMainLoop({
  onFatal,
}: {
  onFatal: (error: unknown) => void;
}) {
  const interval = parseSeconds(
    "HEARTBEAT_INTERVAL_SECONDS",
    process.env.HEARTBEAT_INTERVAL_SECONDS ?? "60",
  );

  logger.info(
    {
      version: CONNECTOR_VERSION,
      heartbeatIntervalSeconds: interval,
      ecorizeUrl: process.env.ECORIZE_URL,
      logLevel: logger.level,
    },
    "Connector starting",
  );

  let cycle = 0;
  const sendHeartbeat = async () => {
    const cycleLogger = logger.child({ cycle });

    let gridvisVersion: string | undefined;
    // Why GridVis can't be reached, shown to the user.
    let sourceMessage: string | undefined;
    let remoteStatus:
      | "ok"
      | "error_connection_failed"
      | "error_auth_failed"
      | "error_other";
    try {
      const { version } = await gridvisHeartbeat({
        client: createGridvisClient(abortController.signal, cycleLogger),
        timeoutMs: (interval / 2) * 1000,
      });
      gridvisVersion = version;
      remoteStatus = "ok";
    } catch (error) {
      if (abortController.signal.aborted) throw error;

      logger.warn(
        { err: error, cycle },
        "GridVis unreachable during heartbeat",
      );
      sourceMessage = failureMessage(error);

      if (error instanceof RequestError) {
        if (error.status === 401) {
          remoteStatus = "error_auth_failed";
        } else {
          remoteStatus = "error_connection_failed";
        }
      } else {
        remoteStatus = "error_other";
      }
    }

    const listedBefore = new Set(scheduler.keys());

    const { connectorId, mappings, refreshInventory } = await ecorizeHeartbeat({
      client: createEcorizeClient(abortController.signal, cycleLogger),
      software: { name: CONNECTOR_NAME, version: CONNECTOR_VERSION },
      heartbeatIntervalSeconds: interval,
      source: {
        status: remoteStatus,
        name: GRIDVIS_NAME,
        // Only known while GridVis answers.
        ...(gridvisVersion === undefined ? {} : { version: gridvisVersion }),
        ...(sourceMessage === undefined ? {} : { message: sourceMessage }),
      },
      timeoutMs: (interval / 2) * 1000,
    });

    logger.info(
      {
        gridvisVersion,
        connectorId,
        version: CONNECTOR_VERSION,
        remoteStatus,
        mappingCount: mappings.length,
        refreshInventory,
      },
      "Heartbeat acknowledged",
    );

    const listedNow = new Set(scheduler.keys());

    const offer = (job: Job) => {
      if (listedBefore.has(job.key) && !listedNow.has(job.key)) {
        cycleLogger.debug(
          { job: job.key },
          "Job ran while the heartbeat was in flight, not offered until the next heartbeat",
        );
        return;
      }

      scheduler.offer(job);
    };

    for (const mapping of mappings) {
      offer(
        ingestMapping({
          mapping,
        }),
      );
    }

    if (refreshInventory) {
      offer(refreshInventoryJob());
    }
  };

  let consecutiveFailures = 0;
  const runHeartbeat = () => {
    cycle += 1;

    sendHeartbeat()
      .then(() => {
        // An acknowledged heartbeat shows that the connection works again. Its "Heartbeat acknowledged" line ends a
        // run of failures in the logs.
        consecutiveFailures = 0;
        return undefined;
      })
      .catch((error: unknown) => {
        if (abortController.signal.aborted) {
          logger.info({ cycle }, "Heartbeat aborted by shutdown");
          return;
        }

        consecutiveFailures += 1;
        logger.warn(
          { err: error, cycle, consecutiveFailures },
          "Heartbeat failed",
        );
      })
      .then(() => {
        if (!abortController.signal.aborted) scheduleNextHeartbeat();
      })
      .catch((error: unknown) => {
        logger.fatal({ err: error, cycle }, "Heartbeat loop crashed");
        onFatal(error);
      });
  };

  let nextHeartbeat: NodeJS.Timeout | undefined;
  const scheduleNextHeartbeat = () => {
    nextHeartbeat = setTimeout(runHeartbeat, interval * 1000);
  };

  abortController.signal.addEventListener("abort", () => {
    clearTimeout(nextHeartbeat);
  });

  runHeartbeat();
}
