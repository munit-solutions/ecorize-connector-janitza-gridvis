import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONNECTOR_NAME, CONNECTOR_VERSION } from "./version.js";

const logger = {
  level: "info",
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  fatal: vi.fn(),
  child: vi.fn(),
};
logger.child.mockReturnValue(logger);

const pino = vi.fn(() => logger);
vi.mock("pino", () => ({ default: pino }));

const isatty = vi.fn();
vi.mock("node:tty", () => ({ isatty }));

const gridvisHeartbeat = vi.fn();
const ecorizeHeartbeat = vi.fn();
vi.mock("./gridvis/heartbeat.js", () => ({ heartbeat: gridvisHeartbeat }));
vi.mock("./ecorize/heartbeat.js", () => ({ heartbeat: ecorizeHeartbeat }));

const createGridvisClient = vi.fn();
const createEcorizeClient = vi.fn();
vi.mock("./gridvis/client.js", () => ({ createGridvisClient }));
vi.mock("./ecorize/client.js", () => ({ createEcorizeClient }));

const scheduler = { offer: vi.fn(), drained: vi.fn(), keys: vi.fn() };
const createScheduler = vi.fn();
vi.mock("./scheduler.js", () => ({ createScheduler }));

const ingestMapping = vi.fn();
vi.mock("./jobs/ingest-mapping.js", () => ({ ingestMapping }));

const gridvisClient = { name: "gridvis client" };
const ecorizeClient = { name: "ecorize client" };

const aMapping = (id: string) => ({
  id,
  deviceId: "WzEsIlBsYW50Iiw3XQ",
  channelId: "WzEsIlVfRWZmZWN0aXZlIiwiTDEiLDkwMCxmYWxzZV0",
  requestedFrom: "2026-03-01T00:00:00.000Z",
  checkedUntil: null,
  newestValueAt: null,
  lastSyncedAt: null,
  temporalType: "interval",
  revision: 0,
});

const INTERVAL_SECONDS = 10;
const INTERVAL_MS = INTERVAL_SECONDS * 1000;

// The module keeps its abort controller at module level, so every test gets a fresh copy.
const importMainLoop = async () => await import("./mainLoop.js");

const flushMicrotasks = async () => await vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
  vi.stubEnv("HEARTBEAT_INTERVAL_SECONDS", String(INTERVAL_SECONDS));

  gridvisHeartbeat.mockResolvedValue({ version: "9.1.0" });
  ecorizeHeartbeat.mockResolvedValue({
    connectorId: "connector-1",
    mappings: [],
  });
  createGridvisClient.mockReturnValue(gridvisClient);
  createEcorizeClient.mockReturnValue(ecorizeClient);
  createScheduler.mockReturnValue(scheduler);
  scheduler.drained.mockResolvedValue(undefined);
  scheduler.keys.mockReturnValue([]);
  ingestMapping.mockImplementation(
    ({ mapping }: { mapping: { id: string } }) => ({
      key: `mapping:${mapping.id}`,
      run: vi.fn(),
    }),
  );
});

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("startMainLoop", () => {
  it("throws when the heartbeat interval is not a positive integer", async () => {
    vi.stubEnv("HEARTBEAT_INTERVAL_SECONDS", "0");
    const { startMainLoop } = await importMainLoop();

    expect(() => startMainLoop({ onFatal: vi.fn() })).toThrow(
      "Could not parse the environment variable `HEARTBEAT_INTERVAL_SECONDS` to a positive integer.",
    );
    expect(gridvisHeartbeat).not.toHaveBeenCalled();
  });

  it("sends a GridVis heartbeat followed by an Ecorize heartbeat right away", async () => {
    const { startMainLoop } = await importMainLoop();

    startMainLoop({ onFatal: vi.fn() });
    await flushMicrotasks();

    expect(gridvisHeartbeat).toHaveBeenCalledExactlyOnceWith({
      client: gridvisClient,
      timeoutMs: INTERVAL_MS / 2,
    });
    expect(ecorizeHeartbeat).toHaveBeenCalledExactlyOnceWith({
      client: ecorizeClient,
      software: { name: CONNECTOR_NAME, version: CONNECTOR_VERSION },
      heartbeatIntervalSeconds: INTERVAL_SECONDS,
      source: { status: "ok", name: "Janitza GridVis", version: "9.1.0" },
      timeoutMs: INTERVAL_MS / 2,
    });
    expect(gridvisHeartbeat.mock.invocationCallOrder[0]).toBeLessThan(
      ecorizeHeartbeat.mock.invocationCallOrder[0]!,
    );
    expect(logger.info).toHaveBeenCalledWith(
      {
        connectorId: "connector-1",
        gridvisVersion: "9.1.0",
        version: CONNECTOR_VERSION,
        remoteStatus: "ok",
        mappingCount: 0,
      },
      "Heartbeat acknowledged",
    );
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("creates one scheduler that runs a single job at a time", async () => {
    await importMainLoop();

    expect(createScheduler).toHaveBeenCalledExactlyOnceWith({
      logger,
      signal: expect.any(AbortSignal) as AbortSignal,
      concurrency: 1,
    });
  });

  it("offers an ingest job for every mapping the heartbeat returns", async () => {
    ecorizeHeartbeat.mockResolvedValue({
      connectorId: "connector-1",
      mappings: [aMapping("mapping-a"), aMapping("mapping-b")],
    });
    const { startMainLoop } = await importMainLoop();

    startMainLoop({ onFatal: vi.fn() });
    await flushMicrotasks();

    expect(ingestMapping).toHaveBeenCalledTimes(2);
    expect(ingestMapping).toHaveBeenNthCalledWith(1, {
      mapping: aMapping("mapping-a"),
    });
    expect(ingestMapping).toHaveBeenNthCalledWith(2, {
      mapping: aMapping("mapping-b"),
    });
    expect(scheduler.offer).toHaveBeenCalledTimes(2);
    expect(scheduler.offer).toHaveBeenNthCalledWith(
      1,
      ingestMapping.mock.results[0]!.value,
    );
    expect(scheduler.offer).toHaveBeenNthCalledWith(
      2,
      ingestMapping.mock.results[1]!.value,
    );
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ mappingCount: 2 }),
      "Heartbeat acknowledged",
    );
  });

  it("offers the mappings again on every heartbeat", async () => {
    ecorizeHeartbeat.mockResolvedValue({
      connectorId: "connector-1",
      mappings: [aMapping("mapping-a")],
    });
    const { startMainLoop } = await importMainLoop();

    startMainLoop({ onFatal: vi.fn() });
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);

    expect(scheduler.offer).toHaveBeenCalledTimes(2);
  });

  it("offers no jobs when the Ecorize heartbeat fails", async () => {
    ecorizeHeartbeat.mockRejectedValue(new Error("Ecorize responded with 503"));
    const { startMainLoop } = await importMainLoop();

    startMainLoop({ onFatal: vi.fn() });
    await flushMicrotasks();

    expect(ingestMapping).not.toHaveBeenCalled();
    expect(scheduler.offer).not.toHaveBeenCalled();
  });

  describe("when a job finished while the heartbeat was in flight", () => {
    // The scheduler is asked for its keys once before and once after the
    // Ecorize heartbeat; the job is listed the first time but gone the second.
    const jobFinishedDuringHeartbeat = (key: string) => {
      scheduler.keys.mockReturnValueOnce([key]).mockReturnValueOnce([]);
    };

    it("skips that job until the next heartbeat", async () => {
      ecorizeHeartbeat.mockResolvedValue({
        connectorId: "connector-1",
        mappings: [aMapping("mapping-a"), aMapping("mapping-b")],
      });
      jobFinishedDuringHeartbeat("mapping:mapping-a");
      const { startMainLoop } = await importMainLoop();

      startMainLoop({ onFatal: vi.fn() });
      await flushMicrotasks();

      expect(scheduler.offer).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ key: "mapping:mapping-b" }),
      );
      expect(logger.debug).toHaveBeenCalledExactlyOnceWith(
        { job: "mapping:mapping-a" },
        "Job ran while the heartbeat was in flight, not offered until the next heartbeat",
      );
    });

    it("offers the job again on the following heartbeat", async () => {
      ecorizeHeartbeat.mockResolvedValue({
        connectorId: "connector-1",
        mappings: [aMapping("mapping-a")],
      });
      jobFinishedDuringHeartbeat("mapping:mapping-a");
      const { startMainLoop } = await importMainLoop();

      startMainLoop({ onFatal: vi.fn() });
      await flushMicrotasks();
      expect(scheduler.offer).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(INTERVAL_MS);

      expect(scheduler.offer).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ key: "mapping:mapping-a" }),
      );
    });

    it("reads the scheduler's keys just before and just after the Ecorize heartbeat", async () => {
      const { startMainLoop } = await importMainLoop();

      startMainLoop({ onFatal: vi.fn() });
      await flushMicrotasks();

      const [before, after] = scheduler.keys.mock.invocationCallOrder;
      const [gridvis] = gridvisHeartbeat.mock.invocationCallOrder;
      const [ecorize] = ecorizeHeartbeat.mock.invocationCallOrder;
      expect(scheduler.keys).toHaveBeenCalledTimes(2);
      expect(before).toBeGreaterThan(gridvis!);
      expect(before).toBeLessThan(ecorize!);
      expect(after).toBeGreaterThan(ecorize!);
    });
  });

  it("still offers a job that is listed before and after the heartbeat", async () => {
    ecorizeHeartbeat.mockResolvedValue({
      connectorId: "connector-1",
      mappings: [aMapping("mapping-a")],
    });
    scheduler.keys.mockReturnValue(["mapping:mapping-a"]);
    const { startMainLoop } = await importMainLoop();

    startMainLoop({ onFatal: vi.fn() });
    await flushMicrotasks();

    // Whether it is running or waiting, the scheduler decides what to do with it.
    expect(scheduler.offer).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ key: "mapping:mapping-a" }),
    );
    expect(logger.debug).not.toHaveBeenCalled();
  });

  it("offers a job that only appeared in the scheduler during the heartbeat", async () => {
    ecorizeHeartbeat.mockResolvedValue({
      connectorId: "connector-1",
      mappings: [aMapping("mapping-a")],
    });
    scheduler.keys
      .mockReturnValueOnce([])
      .mockReturnValueOnce(["mapping:mapping-a"]);
    const { startMainLoop } = await importMainLoop();

    startMainLoop({ onFatal: vi.fn() });
    await flushMicrotasks();

    expect(scheduler.offer).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ key: "mapping:mapping-a" }),
    );
  });

  it("still offers the mappings when GridVis is unreachable", async () => {
    gridvisHeartbeat.mockRejectedValue(new Error("GridVis unreachable"));
    ecorizeHeartbeat.mockResolvedValue({
      connectorId: "connector-1",
      mappings: [aMapping("mapping-a")],
    });
    const { startMainLoop } = await importMainLoop();

    startMainLoop({ onFatal: vi.fn() });
    await flushMicrotasks();

    expect(scheduler.offer).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ key: "mapping:mapping-a" }),
    );
  });

  describe("when GridVis is unreachable", () => {
    // Module resets give the main loop its own copy of `RequestError`, so the
    // errors have to be built from that copy for `instanceof` to hold.
    const requestError = async (status?: number) =>
      new (await import("./util/withErrorReporting.js")).RequestError({
        method: "GET",
        url: "https://gridvis.example.com/rest/common/info/version/full",
        status,
        cause: status === undefined ? new Error("ECONNREFUSED") : undefined,
      });

    it.each([
      {
        description: "a 401 response as an authentication failure",
        createError: async () => await requestError(401),
        remoteStatus: "error_auth_failed",
        message:
          "GET https://gridvis.example.com/rest/common/info/version/full responded with 401",
      },
      {
        description: "any other failed request as a connection failure",
        createError: async () => await requestError(503),
        remoteStatus: "error_connection_failed",
        message:
          "GET https://gridvis.example.com/rest/common/info/version/full responded with 503",
      },
      {
        description:
          "a request that never got a response as a connection failure",
        createError: async () => await requestError(),
        remoteStatus: "error_connection_failed",
        message:
          "GET https://gridvis.example.com/rest/common/info/version/full failed: ECONNREFUSED",
      },
      {
        description: "an unexpected error as an other error",
        createError: async () =>
          await Promise.resolve(new Error("unexpected version body")),
        remoteStatus: "error_other",
        message: "unexpected version body",
      },
    ])(
      "still sends the Ecorize heartbeat and reports $description",
      async ({ createError, remoteStatus, message }) => {
        const { startMainLoop } = await importMainLoop();
        const error = await createError();
        gridvisHeartbeat.mockRejectedValue(error);

        startMainLoop({ onFatal: vi.fn() });
        await flushMicrotasks();

        expect(ecorizeHeartbeat).toHaveBeenCalledExactlyOnceWith({
          client: ecorizeClient,
          software: { name: CONNECTOR_NAME, version: CONNECTOR_VERSION },
          heartbeatIntervalSeconds: INTERVAL_SECONDS,
          // Without GridVis's version, which it didn't tell, but with why it couldn't reach GridVis.
          source: { status: remoteStatus, name: "Janitza GridVis", message },
          timeoutMs: INTERVAL_MS / 2,
        });
        expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
          { err: error, cycle: 1 },
          "GridVis unreachable during heartbeat",
        );
        expect(logger.info).toHaveBeenCalledWith(
          {
            connectorId: "connector-1",
            gridvisVersion: undefined,
            version: CONNECTOR_VERSION,
            remoteStatus,
            mappingCount: 0,
          },
          "Heartbeat acknowledged",
        );
      },
    );

    it("does not count the cycle as a failed heartbeat", async () => {
      gridvisHeartbeat.mockRejectedValue(new Error("GridVis unreachable"));
      const { startMainLoop } = await importMainLoop();

      startMainLoop({ onFatal: vi.fn() });
      await flushMicrotasks();
      await vi.advanceTimersByTimeAsync(INTERVAL_MS);

      expect(logger.warn).not.toHaveBeenCalledWith(
        expect.anything(),
        "Heartbeat failed",
      );
    });

    it("reports the connection as ok again once GridVis responds", async () => {
      gridvisHeartbeat.mockRejectedValueOnce(new Error("GridVis unreachable"));
      const { startMainLoop } = await importMainLoop();

      startMainLoop({ onFatal: vi.fn() });
      await flushMicrotasks();
      await vi.advanceTimersByTimeAsync(INTERVAL_MS);

      expect(ecorizeHeartbeat).toHaveBeenCalledTimes(2);
      expect(ecorizeHeartbeat).toHaveBeenLastCalledWith(
        expect.objectContaining({
          source: { status: "ok", name: "Janitza GridVis", version: "9.1.0" },
        }),
      );
    });
  });

  it("reports the configured interval to Ecorize and derives the timeouts from it", async () => {
    vi.stubEnv("HEARTBEAT_INTERVAL_SECONDS", "30");
    const { startMainLoop } = await importMainLoop();

    startMainLoop({ onFatal: vi.fn() });
    await flushMicrotasks();

    expect(gridvisHeartbeat).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ timeoutMs: 15_000 }),
    );
    expect(ecorizeHeartbeat).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        heartbeatIntervalSeconds: 30,
        timeoutMs: 15_000,
      }),
    );
  });

  it("falls back to a 60 second interval when none is configured", async () => {
    vi.stubEnv("HEARTBEAT_INTERVAL_SECONDS", undefined);
    const { startMainLoop } = await importMainLoop();

    startMainLoop({ onFatal: vi.fn() });
    await flushMicrotasks();

    expect(ecorizeHeartbeat).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        heartbeatIntervalSeconds: 60,
        timeoutMs: 30_000,
      }),
    );
  });

  it("logs the connector version, interval, ecorize address and log level on start", async () => {
    vi.stubEnv("ECORIZE_URL", "https://ecorize.example.com");
    const { startMainLoop } = await importMainLoop();

    startMainLoop({ onFatal: vi.fn() });

    expect(logger.info).toHaveBeenCalledWith(
      {
        version: CONNECTOR_VERSION,
        heartbeatIntervalSeconds: INTERVAL_SECONDS,
        ecorizeUrl: "https://ecorize.example.com",
        logLevel: "info",
      },
      "Connector starting",
    );
  });

  it("repeats the heartbeat once per interval with an increasing cycle number", async () => {
    const { startMainLoop } = await importMainLoop();

    startMainLoop({ onFatal: vi.fn() });
    await flushMicrotasks();
    expect(gridvisHeartbeat).toHaveBeenCalledTimes(1);
    expect(logger.child).toHaveBeenLastCalledWith({ cycle: 1 });

    await vi.advanceTimersByTimeAsync(INTERVAL_MS - 1);
    expect(gridvisHeartbeat).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(gridvisHeartbeat).toHaveBeenCalledTimes(2);
    expect(logger.child).toHaveBeenLastCalledWith({ cycle: 2 });

    await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    expect(gridvisHeartbeat).toHaveBeenCalledTimes(3);
    expect(logger.child).toHaveBeenLastCalledWith({ cycle: 3 });
  });

  it("waits for the heartbeat to finish before starting the next interval", async () => {
    const pendingHeartbeat = Promise.withResolvers<{ version: string }>();
    gridvisHeartbeat.mockReturnValueOnce(pendingHeartbeat.promise);
    const { startMainLoop } = await importMainLoop();

    startMainLoop({ onFatal: vi.fn() });
    await vi.advanceTimersByTimeAsync(INTERVAL_MS * 3);
    expect(gridvisHeartbeat).toHaveBeenCalledTimes(1);

    pendingHeartbeat.resolve({ version: "9.1.0" });
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);

    expect(gridvisHeartbeat).toHaveBeenCalledTimes(2);
  });

  it("logs a failed heartbeat as a warning and keeps the loop running", async () => {
    const error = new Error("Ecorize responded with 503");
    ecorizeHeartbeat.mockRejectedValueOnce(error);
    const onFatal = vi.fn();
    const { startMainLoop } = await importMainLoop();

    startMainLoop({ onFatal });
    await flushMicrotasks();

    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
      { err: error, cycle: 1, consecutiveFailures: 1 },
      "Heartbeat failed",
    );
    expect(onFatal).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(INTERVAL_MS);

    expect(gridvisHeartbeat).toHaveBeenCalledTimes(2);
  });

  it("counts consecutive failures", async () => {
    ecorizeHeartbeat
      .mockRejectedValueOnce(new Error("first failure"))
      .mockRejectedValueOnce(new Error("second failure"));
    const { startMainLoop } = await importMainLoop();

    startMainLoop({ onFatal: vi.fn() });
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);

    expect(logger.warn).toHaveBeenLastCalledWith(
      expect.objectContaining({ cycle: 2, consecutiveFailures: 2 }),
      "Heartbeat failed",
    );
  });

  it("resets the failure counter once a heartbeat succeeds again", async () => {
    ecorizeHeartbeat.mockRejectedValueOnce(new Error("first failure"));
    const { startMainLoop } = await importMainLoop();

    startMainLoop({ onFatal: vi.fn() });
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);

    ecorizeHeartbeat.mockRejectedValueOnce(new Error("later failure"));
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);

    expect(logger.warn).toHaveBeenLastCalledWith(
      expect.objectContaining({ cycle: 3, consecutiveFailures: 1 }),
      "Heartbeat failed",
    );
  });

  it("reports a crash of the loop itself through onFatal", async () => {
    const crash = new Error("cannot schedule");
    const onFatal = vi.fn();
    const { startMainLoop } = await importMainLoop();

    startMainLoop({ onFatal });
    vi.spyOn(globalThis, "setTimeout").mockImplementationOnce(() => {
      throw crash;
    });
    await flushMicrotasks();

    expect(logger.fatal).toHaveBeenCalledExactlyOnceWith(
      { err: crash, cycle: 1 },
      "Heartbeat loop crashed",
    );
    expect(onFatal).toHaveBeenCalledExactlyOnceWith(crash);
  });
});

describe("logger times", () => {
  it("writes the time with its offset to UTC", async () => {
    await importMainLoop();
    const [options] = pino.mock.calls[0] as unknown as [
      { transport: { options: { translateTime: string } } },
    ];

    expect(options.transport.options.translateTime).toBe(
      "SYS:yyyy-mm-dd HH:MM:ss o",
    );
  });
});

describe("logger colours", () => {
  const colorize = async () => {
    await importMainLoop();
    const [options] = pino.mock.calls[0] as unknown as [
      { transport: { options: { colorize: boolean } } },
    ];
    return options.transport.options.colorize;
  };

  beforeEach(() => {
    vi.stubEnv("NO_COLOR", undefined);
    vi.stubEnv("FORCE_COLOR", undefined);
  });

  it("colours the logs in a terminal", async () => {
    isatty.mockReturnValue(true);

    expect(await colorize()).toBe(true);
  });

  it("doesn't colour the logs when they don't go to a terminal", async () => {
    isatty.mockReturnValue(false);

    expect(await colorize()).toBe(false);
  });

  it("colours the logs outside a terminal with FORCE_COLOR", async () => {
    isatty.mockReturnValue(false);
    vi.stubEnv("FORCE_COLOR", "1");

    expect(await colorize()).toBe(true);
  });

  it("colours the logs outside a terminal with an empty FORCE_COLOR", async () => {
    isatty.mockReturnValue(false);
    vi.stubEnv("FORCE_COLOR", "");

    expect(await colorize()).toBe(true);
  });

  it.each(["0", "false"])(
    "doesn't colour the logs in a terminal with FORCE_COLOR=%s",
    async (value) => {
      isatty.mockReturnValue(true);
      vi.stubEnv("FORCE_COLOR", value);

      expect(await colorize()).toBe(false);
    },
  );

  it("doesn't colour the logs with NO_COLOR, even with FORCE_COLOR", async () => {
    isatty.mockReturnValue(true);
    vi.stubEnv("NO_COLOR", "1");
    vi.stubEnv("FORCE_COLOR", "1");

    expect(await colorize()).toBe(false);
  });
});

describe("stopMainLoop", () => {
  it("cancels the scheduled heartbeat and logs the stop", async () => {
    const { startMainLoop, stopMainLoop } = await importMainLoop();

    startMainLoop({ onFatal: vi.fn() });
    await flushMicrotasks();
    expect(gridvisHeartbeat).toHaveBeenCalledTimes(1);

    await stopMainLoop();
    await vi.advanceTimersByTimeAsync(INTERVAL_MS * 2);

    expect(gridvisHeartbeat).toHaveBeenCalledTimes(1);
    expect(logger.info).toHaveBeenLastCalledWith("Connector stopped");
  });

  it("waits for running jobs to drain before reporting the stop", async () => {
    const draining = Promise.withResolvers<undefined>();
    scheduler.drained.mockReturnValue(draining.promise);
    const { startMainLoop, stopMainLoop } = await importMainLoop();

    startMainLoop({ onFatal: vi.fn() });
    await flushMicrotasks();

    let stopped = false;
    const stopping = (async () => {
      await stopMainLoop();
      stopped = true;
    })();
    await flushMicrotasks();

    expect(scheduler.drained).toHaveBeenCalledOnce();
    expect(stopped).toBe(false);
    expect(logger.info).not.toHaveBeenCalledWith("Connector stopped");

    draining.resolve(undefined);
    await stopping;

    expect(stopped).toBe(true);
    expect(logger.info).toHaveBeenLastCalledWith("Connector stopped");
  });

  it("aborts the scheduler's signal so waiting jobs are discarded", async () => {
    const { startMainLoop, stopMainLoop } = await importMainLoop();
    const [{ signal }] = createScheduler.mock.calls[0] as [
      { signal: AbortSignal },
    ];

    startMainLoop({ onFatal: vi.fn() });
    await flushMicrotasks();
    expect(signal.aborted).toBe(false);

    await stopMainLoop();

    expect(signal.aborted).toBe(true);
  });

  it("does not schedule another heartbeat when stopped while one is in flight", async () => {
    const pendingHeartbeat = Promise.withResolvers<{ version: string }>();
    gridvisHeartbeat.mockReturnValueOnce(pendingHeartbeat.promise);
    const { startMainLoop, stopMainLoop } = await importMainLoop();

    startMainLoop({ onFatal: vi.fn() });
    await flushMicrotasks();
    await stopMainLoop();

    pendingHeartbeat.resolve({ version: "9.1.0" });
    await vi.advanceTimersByTimeAsync(INTERVAL_MS * 2);

    expect(gridvisHeartbeat).toHaveBeenCalledTimes(1);
  });

  it("aborts the signal handed to the API clients so in-flight requests are cancelled", async () => {
    const { startMainLoop, stopMainLoop } = await importMainLoop();

    startMainLoop({ onFatal: vi.fn() });
    await flushMicrotasks();

    const [gridvisSignal] = createGridvisClient.mock.calls[0] as [AbortSignal];
    const [ecorizeSignal] = createEcorizeClient.mock.calls[0] as [AbortSignal];
    expect(gridvisSignal).toBe(ecorizeSignal);
    expect(gridvisSignal.aborted).toBe(false);

    await stopMainLoop();

    expect(gridvisSignal.aborted).toBe(true);
  });

  it("doesn't log an error when stopped while the GridVis heartbeat is in flight", async () => {
    const pendingHeartbeat = Promise.withResolvers<{ version: string }>();
    gridvisHeartbeat.mockReturnValueOnce(pendingHeartbeat.promise);
    const { startMainLoop, stopMainLoop } = await importMainLoop();

    startMainLoop({ onFatal: vi.fn() });
    await flushMicrotasks();
    await stopMainLoop();

    pendingHeartbeat.reject(
      new Error("GET https://example.com/rest/1/info failed"),
    );
    await flushMicrotasks();

    expect(ecorizeHeartbeat).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith(
      { cycle: 1 },
      "Heartbeat aborted by shutdown",
    );
  });

  it("doesn't log an error when stopped while the Ecorize heartbeat is in flight", async () => {
    const pendingHeartbeat = Promise.withResolvers<never>();
    ecorizeHeartbeat.mockReturnValueOnce(pendingHeartbeat.promise);
    const { startMainLoop, stopMainLoop } = await importMainLoop();

    startMainLoop({ onFatal: vi.fn() });
    await flushMicrotasks();
    await stopMainLoop();

    pendingHeartbeat.reject(
      new Error("POST https://example.com/api/v1/connector/heartbeat failed"),
    );
    await flushMicrotasks();

    expect(logger.error).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith(
      { cycle: 1 },
      "Heartbeat aborted by shutdown",
    );
  });
});
