import type { createGridvisClient } from "./client.js";
import { getHistValues } from "./sdk/sdk.gen.js";

export const listValues = async (
  {
    client,
    timeoutMs,
  }: {
    client: ReturnType<typeof createGridvisClient>;
    timeoutMs: number;
  },
  project: string,
  deviceId: number,
) =>
  // There's another endpoint: `getAcceptedHistValues`, but I couldn't really figure out what the differences are.
  // Claude found some endpoints where this one returns a value-type twice with different ids, the other endpoint returned them unique,
  // but on the other side, that endpoint returned a different (yet still valid) type on some other types...
  // I chose this one because the docs mention it; but since the generated spec is not correct, I don't know if I can trust it on this.
  (
    await getHistValues({
      client,
      throwOnError: true,
      signal: AbortSignal.timeout(timeoutMs),

      path: { pname: project, devid: deviceId },
    })
  ).data.value;
