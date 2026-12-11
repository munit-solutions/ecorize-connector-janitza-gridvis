import { createEcorizeClient } from "../ecorize/client.js";
import { createGridvisClient } from "../gridvis/client.js";
import { listDevices } from "../gridvis/listDevices.js";
import { listProjects } from "../gridvis/listProjects.js";
import { listValues } from "../gridvis/listValues.js";
import {
  postConnectorInventoryErrors,
  putConnectorInventory,
} from "../ecorize/sdk/sdk.gen.js";
import { gridvisInventory, type GridvisProject } from "../gridvis/inventory.js";
import type { Job } from "../scheduler.js";
import { RequestError } from "../util/withErrorReporting.js";
import { failureMessage } from "../util/failure-message.js";

export const refreshInventory = (): Job => ({
  key: "refresh-inventory",
  run: async (logger, signal) => {
    const ecorize = createEcorizeClient(signal, logger);
    const gridvis = createGridvisClient(signal, logger);
    // Whether GridVis was read and the inventory is being pushed, so a failure is ecorize's, not GridVis's.
    let pushing = false;

    try {
      const projects: GridvisProject[] = [];
      for (const project of await listProjects({
        client: gridvis,
        timeoutMs: 5_000,
      })) {
        const devices: GridvisProject["devices"] = [];
        for (const device of await listDevices(
          {
            client: gridvis,
            timeoutMs: 5_000,
          },
          project.name,
        )) {
          const values = await listValues(
            {
              client: gridvis,
              timeoutMs: 5_000,
            },
            project.name,
            device.id,
          );

          devices.push({
            id: device.id,
            name: device.name,
            values: values.map((v) => ({
              valueType: v.valueType,
              timebase: v.timebase,
              // GridVis's API says it always tells, but a value it doesn't say it records itself is read out of the
              // device, as ecorize took it for connectors before version 2. The value's channel id depends on it.
              // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
              online: v.online ?? false,
            })),
          });
        }

        logger.debug(
          { project: project.name, devices: devices.length },
          "GridVis project discovered",
        );
        projects.push({ name: project.name, devices });
      }

      pushing = true;
      await putConnectorInventory({
        client: ecorize,
        throwOnError: true,
        signal: AbortSignal.timeout(10_000),
        body: gridvisInventory(projects, (item) => {
          logger.warn(
            item,
            "Left out of the inventory, as ecorize can't take it",
          );
        }),
      });

      logger.info(
        {
          projectCount: projects.length,
          deviceCount: projects.reduce(
            (total, project) => total + project.devices.length,
            0,
          ),
        },
        "Inventory pushed",
      );
    } catch (error) {
      if (signal.aborted) throw error;

      try {
        await postConnectorInventoryErrors({
          client: ecorize,
          throwOnError: true,
          signal: AbortSignal.timeout(10_000),
          body: {
            // How reading GridVis failed, or that pushing the inventory did, like when ecorize rejects it, which its
            // message tells.
            status:
              !pushing && error instanceof RequestError
                ? error.status === 401
                  ? "error_auth_failed"
                  : "error_connection_failed"
                : "error_other",
            message: failureMessage(error),
          },
        });
      } catch (reportError) {
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        if (!signal.aborted)
          logger.error(
            reportError,
            "Inventory failure report could not be delivered",
          );
      }

      throw error;
    }
  },
});
