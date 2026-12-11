import type { createGridvisClient } from "./client.js";
import { getVersion } from "./sdk/sdk.gen.js";

export const heartbeat = async ({
  client,
  timeoutMs,
}: {
  client: ReturnType<typeof createGridvisClient>;
  timeoutMs: number;
}) => {
  const { data } = await getVersion({
    client,
    throwOnError: true,
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (data.name !== "version" || typeof data.value !== "string") {
    throw new Error(
      "GridVis GET /common/info/version/full returned an unexpected body: expected a string under `value`",
    );
  }

  return { version: data.value };
};
