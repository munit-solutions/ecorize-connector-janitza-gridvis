import type { Logger } from "pino";
import { withErrorReporting } from "../util/withErrorReporting.js";
import { withRequestLogging } from "../util/withRequestLogging.js";
import { createClient } from "./sdk/client/client.gen.js";

let initialClientSetup = true;
const getToken = (logger: Logger) => {
  if (process.env.GRIDVIS_USERNAME || process.env.GRIDVIS_PASSWORD) {
    if (initialClientSetup)
      logger.info(
        {
          gridvisUrl: process.env.GRIDVIS_URL,
          gridvisUsername: process.env.GRIDVIS_USERNAME,
        },
        "Addressing GridVis with HTTP Basic credentials",
      );
    initialClientSetup = false;
    return `${process.env.GRIDVIS_USERNAME}:${process.env.GRIDVIS_PASSWORD}`;
  } else {
    if (initialClientSetup)
      logger.info(
        { gridvisUrl: process.env.GRIDVIS_URL },
        "Addressing GridVis without credentials",
      );
    initialClientSetup = false;
    return undefined;
  }
};

export const createGridvisClient = (signal: AbortSignal, logger: Logger) =>
  withErrorReporting(
    createClient({
      baseUrl: `${process.env.GRIDVIS_URL.replace(/\/+$/, "")}/rest`,
      headers: {
        Accept: "application/json",
      },
      auth: getToken(logger),
      fetch: withRequestLogging(logger, async (input, init) => {
        const requestSignal =
          init && "signal" in init
            ? init.signal
            : input instanceof Request
              ? input.signal
              : undefined;

        return await fetch(input, {
          ...init,
          signal: requestSignal
            ? AbortSignal.any([requestSignal, signal])
            : signal,
        });
      }),
    }),
  );
