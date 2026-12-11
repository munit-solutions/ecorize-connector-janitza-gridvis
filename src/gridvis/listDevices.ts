import type { createGridvisClient } from "./client.js";
import { getDevList } from "./sdk/sdk.gen.js";

export const listDevices = async (
  {
    client,
    timeoutMs,
  }: {
    client: ReturnType<typeof createGridvisClient>;
    timeoutMs: number;
  },
  project: string,
) =>
  (
    await getDevList({
      client,
      throwOnError: true,
      signal: AbortSignal.timeout(timeoutMs),

      path: { pname: project },
    })
  ).data.device;
