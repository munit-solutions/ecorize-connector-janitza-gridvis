import pino, { type Level } from "pino";
import { describe, expect, it, vi } from "vitest";
import { withRequestLogging } from "./withRequestLogging.js";

// A pino logger that keeps every line it is given, so a test can assert on what
// was logged and at which level.
const capturingLogger = (level: Level) => {
  const lines: ({ level: number; msg: string } & Record<string, unknown>)[] =
    [];

  return {
    lines,
    logger: pino(
      { level, base: null, timestamp: false },
      {
        write: (line: string) => {
          lines.push(JSON.parse(line) as (typeof lines)[number]);
        },
      },
    ),
  };
};

const TRACE = 10;
const DEBUG = 20;

const aRequest = () =>
  new Request(
    "https://example.com/api/v1/connector/mappings/5b2f8c1e-2c3a-4d5e-9f10-1a2b3c4d5e6f/values",
    {
      method: "POST",
      headers: {
        Authorization: "Bearer secret-api-key",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ id: "mapping-a", values: [] }),
    },
  );

const aResponse = () =>
  new Response(JSON.stringify({ ingested: 0 }), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "Set-Cookie": "session=secret",
    },
  });

describe("withRequestLogging", () => {
  it("logs the requests and responses with their headers and bodies at trace, without credentials", async () => {
    const { logger, lines } = capturingLogger("trace");
    const fetchFn = withRequestLogging(
      logger,
      vi.fn<typeof fetch>(async () => Promise.resolve(aResponse())),
    );

    await fetchFn(aRequest());

    expect(lines.filter(({ level }) => level === TRACE)).toEqual([
      {
        level: TRACE,
        method: "POST",
        url: "https://example.com/api/v1/connector/mappings/5b2f8c1e-2c3a-4d5e-9f10-1a2b3c4d5e6f/values",
        headers: {
          authorization: "[Redacted]",
          "content-type": "application/json",
        },
        body: '{"id":"mapping-a","values":[]}',
        msg: "Request started",
      },
      {
        level: TRACE,
        method: "POST",
        url: "https://example.com/api/v1/connector/mappings/5b2f8c1e-2c3a-4d5e-9f10-1a2b3c4d5e6f/values",
        status: 200,
        headers: {
          "content-type": "application/json",
          "set-cookie": "[Redacted]",
        },
        body: '{"ingested":0}',
        msg: "Response details",
      },
    ]);
  });

  it("leaves the bodies to the request and the client", async () => {
    const { logger } = capturingLogger("trace");
    const sentBodies: string[] = [];
    const fetchFn = withRequestLogging(logger, async (input) => {
      sentBodies.push(await (input as Request).text());
      return aResponse();
    });

    const response = await fetchFn(aRequest());

    expect(sentBodies).toEqual(['{"id":"mapping-a","values":[]}']);
    expect(await response.json()).toEqual({ ingested: 0 });
  });

  it("refuses anything but a request", async () => {
    const fetchFn = withRequestLogging(
      pino({ enabled: false }),
      vi.fn<typeof fetch>(async () => Promise.resolve(aResponse())),
    );

    await expect(fetchFn("https://example.com")).rejects.toThrow(
      "Only a Request can be logged, like the SDK clients pass.",
    );
  });

  it("logs only the status and duration while debugging", async () => {
    const { logger, lines } = capturingLogger("debug");
    const fetchFn = withRequestLogging(
      logger,
      vi.fn<typeof fetch>(async () => Promise.resolve(aResponse())),
    );

    await fetchFn(aRequest());

    expect(lines).toEqual([
      {
        level: DEBUG,
        method: "POST",
        url: "https://example.com/api/v1/connector/mappings/5b2f8c1e-2c3a-4d5e-9f10-1a2b3c4d5e6f/values",
        status: 200,
        durationMs: expect.any(Number) as number,
        msg: "Response received",
      },
    ]);
  });

  it("logs a request that got no response while debugging", async () => {
    const { logger, lines } = capturingLogger("debug");
    const fetchFn = withRequestLogging(
      logger,
      vi.fn<typeof fetch>(async () =>
        Promise.reject(new TypeError("fetch failed")),
      ),
    );

    await expect(fetchFn(aRequest())).rejects.toThrow("fetch failed");

    expect(lines).toEqual([
      expect.objectContaining({
        level: DEBUG,
        err: expect.objectContaining({ message: "fetch failed" }) as unknown,
        msg: "Request failed",
      }),
    ]);
  });
});
