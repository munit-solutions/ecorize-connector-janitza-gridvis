import type { Logger } from "pino";

// Their values are never logged, not even at `trace`.
const CREDENTIAL_HEADERS = new Set(["authorization", "cookie", "set-cookie"]);

const loggedHeaders = (headers: Headers) =>
  Object.fromEntries(
    [...headers].map(([name, value]) => [
      name,
      CREDENTIAL_HEADERS.has(name) ? "[Redacted]" : value,
    ]),
  );

export const withRequestLogging =
  (logger: Logger, fetchFn: typeof fetch): typeof fetch =>
  async (input, init) => {
    // The SDK clients always pass a request. Building one from another input would take over a streamed body, which
    // then couldn't be sent.
    if (!(input instanceof Request))
      throw new TypeError(
        "Only a Request can be logged, like the SDK clients pass.",
      );

    const requestLogger = logger.child({
      method: input.method,
      url: input.url,
    });
    // Reading the bodies takes time and memory, so only when they are logged.
    const tracing = requestLogger.isLevelEnabled("trace");

    if (tracing) {
      // A copy, so the request can still send its body.
      const request = input.clone();
      requestLogger.trace(
        {
          headers: loggedHeaders(request.headers),
          body: await request.text(),
        },
        "Request started",
      );
    }

    const startedAt = Date.now();

    try {
      const response = await fetchFn(input, init);
      const durationMs = Date.now() - startedAt;

      if (tracing)
        requestLogger.trace(
          {
            status: response.status,
            headers: loggedHeaders(response.headers),
            // A copy, so the client can still read the body.
            body: await response.clone().text(),
          },
          "Response details",
        );

      requestLogger.debug(
        { status: response.status, durationMs },
        "Response received",
      );

      return response;
    } catch (error: unknown) {
      requestLogger.debug(
        { err: error, durationMs: Date.now() - startedAt },
        "Request failed",
      );

      throw error;
    }
  };
