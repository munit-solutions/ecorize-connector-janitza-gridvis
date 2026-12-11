import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import pino from "pino";
import { createGridvisClient } from "./client.js";
import { heartbeat } from "./heartbeat.js";

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
  });

describe("heartbeat", () => {
  beforeEach(() => {
    vi.stubEnv("GRIDVIS_URL", "https://example.com");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const client = () =>
    createGridvisClient(new AbortController().signal, pino({ enabled: false }));

  it("returns the version of GridVis", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Promise.resolve(
          json({
            name: "version",
            value: "Janitza-GridVis Service 9.2.64(253)",
          }),
        ),
      ),
    );

    expect(await heartbeat({ client: client(), timeoutMs: 30_000 })).toEqual({
      version: "Janitza-GridVis Service 9.2.64(253)",
    });
  });

  it("gives up after the given milliseconds", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Promise.resolve(json({ name: "version", value: "9.2.64" })),
      ),
    );

    await heartbeat({ client: client(), timeoutMs: 30_000 });

    expect(timeout).toHaveBeenCalledExactlyOnceWith(30_000);
  });

  it("fails on a body without the version", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Promise.resolve(json({ name: "other" }))),
    );

    await expect(
      heartbeat({ client: client(), timeoutMs: 30_000 }),
    ).rejects.toThrow(
      "GridVis GET /common/info/version/full returned an unexpected body: expected a string under `value`",
    );
  });
});
