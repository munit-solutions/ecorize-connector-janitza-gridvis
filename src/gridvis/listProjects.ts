import type { createGridvisClient } from "./client.js";
import { getProjects } from "./sdk/sdk.gen.js";

export const listProjects = async ({
  client,
  timeoutMs,
}: {
  client: ReturnType<typeof createGridvisClient>;
  timeoutMs: number;
}) => {
  const { data } = await getProjects({
    client,
    throwOnError: true,
    signal: AbortSignal.timeout(timeoutMs),
  });

  return data?.project ?? [];
};
