import type { createEcorizeClient } from "./client.js";
import { postConnectorHeartbeat } from "./sdk/sdk.gen.js";
import type { PostConnectorHeartbeatData } from "./sdk/types.gen.js";

export const heartbeat = async ({
  client,
  timeoutMs,
  ...body
}: PostConnectorHeartbeatData["body"] & {
  client: ReturnType<typeof createEcorizeClient>;
  timeoutMs: number;
}) =>
  (
    await postConnectorHeartbeat({
      client,
      throwOnError: true,
      body,
      signal: AbortSignal.timeout(timeoutMs),
    })
  ).data;
