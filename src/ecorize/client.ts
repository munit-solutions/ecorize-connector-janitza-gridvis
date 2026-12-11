import type { Logger } from "pino";
import { withErrorReporting } from "../util/withErrorReporting.js";
import { withRequestLogging } from "../util/withRequestLogging.js";
import { createClient } from "./sdk/client/client.gen.js";

export const createEcorizeClient = (signal: AbortSignal, logger: Logger) =>
  withErrorReporting(
    createClient({
      baseUrl: `${process.env.ECORIZE_URL.replace(/\/+$/, "")}/api/v1`,
      auth: () => process.env.ECORIZE_API_KEY,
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
