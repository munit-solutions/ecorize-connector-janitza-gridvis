import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PostConnectorHeartbeatResponses } from "../ecorize/sdk/types.gen.js";
import { RequestError } from "../util/withErrorReporting.js";
import { fetchStart, ingestMapping } from "./ingest-mapping.js";
import { deviceId, valueId, type GridvisAddress } from "../gridvis/ids.js";

type Mapping = PostConnectorHeartbeatResponses[200]["mappings"][number];

type WindowReport =
  | {
      id: string;
      revision: number;
      window: { from: string; to: string };
      status: string;
      temporalType: "interval" | "point";
      values: (
        | { startTime: string; endTime: string; value: number }
        | { time: string; value: number }
      )[];
    }
  | {
      id: string;
      revision: number;
      status: "error_not_found" | "error_rejected" | "error_other";
      message: string;
    };

// Mirror the limits in `ingest-mapping.ts`. Deliberately duplicated so a change
// to either has to be a conscious change to these tests.
const MAX_VALUES_PER_WINDOW = 10_000;
const MAX_WINDOWS_PER_RUN = 12;
const EXPECTED_RECORDING_DELAY_MS = 24 * 60 * 60 * 1000;

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const NOW = new Date("2026-03-01T12:00:00Z");
// Values are fetched up to here, leaving GridVis the delay to settle.
const HORIZON = new Date(NOW.getTime() - EXPECTED_RECORDING_DELAY_MS);

const before = (ms: number) => new Date(HORIZON.getTime() - ms);

// The GridVis value of the mapping, which the connector reads from the ids of its device and channel.
const ADDRESS: GridvisAddress = {
  pname: "Plant",
  devid: 7,
  value: "U_Effective",
  type: "L1",
  timebase: 900,
  online: false,
};

// A mapping of the GridVis value at the address, which the connector fetches from `fetchFrom`: the start the user chose,
// with no value or window of it in ecorize yet.
const aMapping = ({
  address = ADDRESS,
  fetchFrom = before(HOUR_MS).toISOString(),
  ...overrides
}: Partial<Mapping> & {
  address?: GridvisAddress;
  fetchFrom?: string;
} = {}): Mapping => ({
  id: "5b2f8c1e-2c3a-4d5e-9f10-1a2b3c4d5e6f",
  deviceId: deviceId(address),
  channelId: valueId(address),
  requestedFrom: fetchFrom,
  checkedUntil: null,
  newestValueAt: null,
  lastSyncedAt: null,
  temporalType: "interval",
  revision: 3,
  ...overrides,
});

// GridVis reports instants as nanoseconds since the epoch.
const nanos = (iso: string) => Date.parse(iso) * 1_000_000;

const gridvisValue = (start: string, end: string, avg: number) => ({
  startTime: nanos(start),
  endTime: nanos(end),
  avg,
  min: avg,
  max: avg,
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const histvalues = (values: ReturnType<typeof gridvisValue>[]) =>
  json({ values, online: true, timebase: 900 });

// The `UTC_<millis>` instant format GridVis expects in its timespan filters.
const utcInstant = (param: string | null) => {
  expect(param).toMatch(/^UTC_\d+$/);
  return Number(param!.slice("UTC_".length));
};

type GridvisHandler = (
  request: { url: URL; signal: AbortSignal },
  index: number,
) => Response | Promise<Response>;
type EcorizeHandler = (
  report: WindowReport,
  index: number,
  signal: AbortSignal,
) => Response | Promise<Response>;

// Stands in for both services behind the global `fetch`, on the same origin
// but under the paths each client addresses, and records every request in the
// order it arrived.
const fakeServices = () => {
  const calls: (
    | { service: "gridvis"; url: URL }
    | { service: "ecorize"; report: WindowReport }
  )[] = [];
  let gridvis: GridvisHandler = () => histvalues([]);
  let ecorize: EcorizeHandler = () => json({ ingested: 0 });

  vi.stubGlobal(
    "fetch",
    async (
      input: Request | string | URL,
      init?: RequestInit,
    ): Promise<Response> => {
      const request = input instanceof Request ? input : new Request(input);
      const url = new URL(request.url);
      // Like a real `fetch`, a signal in `init` takes precedence over the one
      // the `Request` was built with.
      const signal = init?.signal ?? request.signal;

      if (signal.aborted) throw signal.reason;

      if (url.pathname.startsWith("/rest/")) {
        const index = calls.filter(
          ({ service }) => service === "gridvis",
        ).length;
        calls.push({ service: "gridvis", url });
        return await gridvis({ url, signal }, index);
      }

      // The mapping's id is in the path, which the report records with what was sent: values or an error.
      const mapping =
        /^\/api\/v1\/connector\/mappings\/([^/]+)\/(values|errors)$/.exec(
          url.pathname,
        );
      if (mapping) {
        const index = calls.filter(
          ({ service }) => service === "ecorize",
        ).length;
        const body = (await request.json()) as Omit<WindowReport, "id">;
        // Which the tests can't tell from the reports: the id goes only in the path, and an error to its own route.
        expect(body).not.toHaveProperty("id");
        expect(mapping[2]).toBe(
          body.status.startsWith("error_") ? "errors" : "values",
        );
        const report = { id: mapping[1], ...body } as WindowReport;
        calls.push({ service: "ecorize", report });
        return await ecorize(report, index, signal);
      }

      throw new Error(`Unexpected request ${request.method} ${request.url}`);
    },
  );

  return {
    calls,
    onGridvis: (handler: GridvisHandler) => {
      gridvis = handler;
    },
    onEcorize: (handler: EcorizeHandler) => {
      ecorize = handler;
    },
    gridvisRequests: () =>
      calls.flatMap((call) => (call.service === "gridvis" ? [call.url] : [])),
    reports: () =>
      calls.flatMap((call) =>
        call.service === "ecorize" ? [call.report] : [],
      ),
  };
};

// A handler that never answers, so the only way out is the request's signal.
const hangUntilAborted = () => {
  const started = Promise.withResolvers<AbortSignal>();

  return {
    started: started.promise,
    handler: async ({ signal }: { signal: AbortSignal }) => {
      started.resolve(signal);
      return await new Promise<Response>((_resolve, reject) => {
        signal.addEventListener("abort", () => {
          // `signal.reason` is whatever the aborter passed; a real `fetch`
          // rejects with exactly that, so the fake does too.
          // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
          reject(signal.reason);
        });
      });
    },
  };
};

const runJob = async (
  mapping: Mapping,
  signal = new AbortController().signal,
  logger = pino({ enabled: false }),
) => await ingestMapping({ mapping }).run(logger, signal);

describe("ingestMapping", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    vi.stubEnv("ECORIZE_URL", "https://example.com");
    vi.stubEnv("ECORIZE_API_KEY", "test-api-key");
    vi.stubEnv("GRIDVIS_URL", "https://example.com");
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("is keyed by the mapping so repeated offers for one mapping collapse into one job", () => {
    const mapping = aMapping();

    expect(ingestMapping({ mapping }).key).toBe(`mapping:${mapping.id}`);
    expect(ingestMapping({ mapping: aMapping({ id: "other" }) }).key).not.toBe(
      ingestMapping({ mapping }).key,
    );
  });

  // GridVis needs a while until a device's values are complete and in order,
  // so the most recent stretch is left alone rather than fetched and
  // corrected later.
  it("logs the mapping's address and revision with every line of its job", () => {
    expect(ingestMapping({ mapping: aMapping() }).bindings).toEqual({
      pname: "Plant",
      devid: 7,
      value: "U_Effective",
      type: "L1",
      timebase: 900,
      online: false,
      revision: 3,
    });
  });

  it("logs how many values GridVis returned next to how many ecorize ingested", async () => {
    const services = fakeServices();
    services.onGridvis(() =>
      histvalues([
        gridvisValue("2026-02-28T11:00:00Z", "2026-02-28T11:15:00Z", 230.1),
      ]),
    );
    services.onEcorize(() => json({ ingested: 0 }));
    const lines: Record<string, unknown>[] = [];
    const logger = pino(
      { base: null, timestamp: false },
      {
        write: (line: string) => {
          lines.push(JSON.parse(line) as Record<string, unknown>);
        },
      },
    );

    await runJob(
      aMapping({ fetchFrom: "2026-02-28T11:00:00Z" }),
      undefined,
      logger,
    );

    expect(lines.filter(({ msg }) => msg === "Mapping ingested")).toEqual([
      {
        level: 30,
        from: "2026-02-28T11:00:00.000Z",
        to: "2026-02-28T12:00:00.000Z",
        valueCount: 1,
        ingested: 0,
        msg: "Mapping ingested",
      },
    ]);
  });

  it("asks GridVis for the mapping's address, from where ecorize left off up to the recording delay", async () => {
    const services = fakeServices();
    const fetchFrom = before(HOUR_MS);

    await runJob(aMapping({ fetchFrom: fetchFrom.toISOString() }));

    const [request] = services.gridvisRequests();
    expect(request?.pathname).toBe(
      "/rest/1/projects/Plant/devices/7/histvalues",
    );
    expect(request?.searchParams.get("value")).toBe("U_Effective");
    expect(request?.searchParams.get("type")).toBe("L1");
    expect(request?.searchParams.get("timebase")).toBe("900");
    expect(request?.searchParams.get("online")).toBe("false");
    expect(utcInstant(request!.searchParams.get("start"))).toBe(
      fetchFrom.getTime(),
    );
    expect(utcInstant(request!.searchParams.get("end"))).toBe(
      HORIZON.getTime(),
    );
  });

  // GridVis keeps the values it records itself apart from those it reads out of the device, and only returns the ones
  // asked for.
  it("asks GridVis for the values it records itself when the mapping's value is one of them", async () => {
    const services = fakeServices();

    await runJob(aMapping({ address: { ...ADDRESS, online: true } }));

    const [request] = services.gridvisRequests();
    expect(request?.searchParams.get("online")).toBe("true");
  });

  describe("when no interval can have completed since the last sync", () => {
    const timebase = 900;

    it("does not ask GridVis or report to ecorize", async () => {
      const services = fakeServices();

      await runJob(
        aMapping({
          address: { ...ADDRESS, timebase },
          fetchFrom: before(5 * MINUTE_MS).toISOString(),
        }),
      );

      expect(services.calls).toEqual([]);
    });

    it("fetches as soon as exactly one timebase has passed", async () => {
      const services = fakeServices();

      await runJob(
        aMapping({
          address: { ...ADDRESS, timebase },
          fetchFrom: before(timebase * 1000).toISOString(),
        }),
      );

      expect(services.gridvisRequests()).toHaveLength(1);
      expect(services.reports()).toHaveLength(1);
    });

    it("treats a sync inside the recording delay as nothing new, however long ago", async () => {
      const services = fakeServices();

      await runJob(
        aMapping({
          address: { ...ADDRESS, timebase },
          fetchFrom: new Date(NOW.getTime() - 6 * HOUR_MS).toISOString(),
        }),
      );

      expect(services.calls).toEqual([]);
    });
  });

  it("hands the values GridVis returned to ecorize for the mapping, in sync once caught up", async () => {
    const services = fakeServices();
    const mapping = aMapping({
      fetchFrom: "2026-02-28T11:00:00Z",
    });
    services.onGridvis(() =>
      histvalues([
        gridvisValue("2026-02-28T11:00:00Z", "2026-02-28T11:15:00Z", 230.1),
        gridvisValue("2026-02-28T11:15:00Z", "2026-02-28T11:30:00Z", 229.8),
      ]),
    );

    await runJob(mapping);

    expect(services.reports()).toEqual([
      {
        id: mapping.id,
        // The revision the heartbeat handed out, so ecorize can ignore the values once the mapping changed.
        revision: 3,
        window: {
          from: "2026-02-28T11:00:00.000Z",
          to: "2026-02-28T12:00:00.000Z",
        },
        status: "in_sync",
        // The kind the heartbeat said the mapping takes.
        temporalType: "interval",
        values: [
          {
            startTime: "2026-02-28T11:00:00.000Z",
            endTime: "2026-02-28T11:15:00.000Z",
            value: 230.1,
          },
          {
            startTime: "2026-02-28T11:15:00.000Z",
            endTime: "2026-02-28T11:30:00.000Z",
            value: 229.8,
          },
        ],
      },
    ]);
  });

  it("hands a mapping of points the value of each interval at its end, like a meter reading", async () => {
    const services = fakeServices();
    const mapping = aMapping({
      fetchFrom: "2026-02-28T11:00:00Z",
      temporalType: "point",
    });
    services.onGridvis(() =>
      histvalues([
        gridvisValue("2026-02-28T11:00:00Z", "2026-02-28T11:15:00Z", 1200.5),
        gridvisValue("2026-02-28T11:15:00Z", "2026-02-28T11:30:00Z", 1201.25),
      ]),
    );

    await runJob(mapping);

    expect(services.reports()).toEqual([
      expect.objectContaining({
        temporalType: "point",
        values: [
          { time: "2026-02-28T11:15:00.000Z", value: 1200.5 },
          { time: "2026-02-28T11:30:00.000Z", value: 1201.25 },
        ],
      }),
    ]);
  });

  // GridVis boundaries carry sub-millisecond digits, like 10:00:00.018545266.
  it("rounds the nanoseconds GridVis reports to the nearest millisecond", async () => {
    const services = fakeServices();
    services.onGridvis(() =>
      histvalues([
        {
          ...gridvisValue(
            "2026-02-28T10:00:00.018Z",
            "2026-02-28T11:00:00.018Z",
            5225.4,
          ),
          startTime: nanos("2026-02-28T10:00:00.018Z") + 545_266,
          endTime: nanos("2026-02-28T11:00:00.018Z") + 545_266,
        },
      ]),
    );

    await runJob(aMapping({ fetchFrom: "2026-02-28T09:00:00Z" }));

    expect(services.reports()).toEqual([
      expect.objectContaining({
        values: [
          {
            startTime: "2026-02-28T10:00:00.019Z",
            endTime: "2026-02-28T11:00:00.019Z",
            value: 5225.4,
          },
        ],
      }),
    ]);
  });

  // 10:00:00.018 in nanoseconds is not exactly representable, and dividing it
  // back lands just below the millisecond.
  it("keeps a whole millisecond the nanoseconds cannot represent exactly", async () => {
    const services = fakeServices();
    services.onGridvis(() =>
      histvalues([
        gridvisValue(
          "2026-02-28T10:00:00.018Z",
          "2026-02-28T11:00:00.018Z",
          5225.4,
        ),
      ]),
    );

    await runJob(aMapping({ fetchFrom: "2026-02-28T09:00:00Z" }));

    expect(services.reports()).toEqual([
      expect.objectContaining({
        values: [
          {
            startTime: "2026-02-28T10:00:00.018Z",
            endTime: "2026-02-28T11:00:00.018Z",
            value: 5225.4,
          },
        ],
      }),
    ]);
  });

  // Seen on a real GridVis: the sub-second offset of the boundaries shifts
  // earlier, so an interval starts before the previous one ended.
  it("clamps an overlap from GridVis recording late onto the previous end, starting from where ecorize left off", async () => {
    const services = fakeServices();
    services.onGridvis(() =>
      histvalues([
        gridvisValue(
          "2026-02-28T10:00:00.153Z",
          "2026-02-28T11:00:00.153Z",
          5225.4,
        ),
        gridvisValue(
          "2026-02-28T11:00:00.017Z",
          "2026-02-28T12:00:00.017Z",
          5228.1,
        ),
      ]),
    );

    await runJob(aMapping({ fetchFrom: "2026-02-28T10:00:00.200Z" }));

    expect(services.reports()).toEqual([
      expect.objectContaining({
        values: [
          {
            startTime: "2026-02-28T10:00:00.200Z",
            endTime: "2026-02-28T11:00:00.153Z",
            value: 5225.4,
          },
          {
            startTime: "2026-02-28T11:00:00.153Z",
            endTime: "2026-02-28T12:00:00.017Z",
            value: 5228.1,
          },
        ],
      }),
    ]);
  });

  it("leaves an overlap larger than GridVis recording late can cause for ecorize to reject", async () => {
    const services = fakeServices();
    services.onGridvis(() =>
      histvalues([
        gridvisValue("2026-02-28T10:00:00Z", "2026-02-28T11:00:00Z", 5225.4),
        gridvisValue("2026-02-28T10:55:00Z", "2026-02-28T11:55:00Z", 5228.1),
      ]),
    );

    await runJob(aMapping({ fetchFrom: "2026-02-28T10:00:00Z" }));

    expect(services.reports()).toEqual([
      expect.objectContaining({
        values: [
          expect.objectContaining({ startTime: "2026-02-28T10:00:00.000Z" }),
          expect.objectContaining({ startTime: "2026-02-28T10:55:00.000Z" }),
        ],
      }),
    ]);
  });

  // Seen on a real GridVis: the same interval recorded twice, with the same
  // value and boundaries a few milliseconds apart.
  it("drops an interval GridVis recorded twice, keeping the first", async () => {
    const services = fakeServices();
    services.onGridvis(() =>
      histvalues([
        gridvisValue(
          "2026-02-28T08:00:00.137Z",
          "2026-02-28T09:00:00.137Z",
          317035,
        ),
        gridvisValue(
          "2026-02-28T08:00:00.202Z",
          "2026-02-28T09:00:00.195Z",
          317035,
        ),
        gridvisValue(
          "2026-02-28T09:00:00.195Z",
          "2026-02-28T10:00:00.196Z",
          317056,
        ),
      ]),
    );

    await runJob(aMapping({ fetchFrom: "2026-02-28T08:00:00.137Z" }));

    expect(services.reports()).toEqual([
      expect.objectContaining({
        values: [
          {
            startTime: "2026-02-28T08:00:00.137Z",
            endTime: "2026-02-28T09:00:00.137Z",
            value: 317035,
          },
          {
            startTime: "2026-02-28T09:00:00.195Z",
            endTime: "2026-02-28T10:00:00.196Z",
            value: 317056,
          },
        ],
      }),
    ]);
  });

  // Seen on a real GridVis: the sub-second offset of the boundaries shifts
  // later, so an interval starts after the previous one ended.
  it("leaves a gap from GridVis recording late as it is", async () => {
    const services = fakeServices();
    services.onGridvis(() =>
      histvalues([
        gridvisValue(
          "2026-02-28T10:00:00.017Z",
          "2026-02-28T11:00:00.017Z",
          5225.4,
        ),
        gridvisValue(
          "2026-02-28T11:00:00.059Z",
          "2026-02-28T12:00:00.059Z",
          5228.1,
        ),
      ]),
    );

    await runJob(aMapping({ fetchFrom: "2026-02-28T10:00:00.017Z" }));

    expect(services.reports()).toEqual([
      expect.objectContaining({
        values: [
          {
            startTime: "2026-02-28T10:00:00.017Z",
            endTime: "2026-02-28T11:00:00.017Z",
            value: 5225.4,
          },
          {
            startTime: "2026-02-28T11:00:00.059Z",
            endTime: "2026-02-28T12:00:00.059Z",
            value: 5228.1,
          },
        ],
      }),
    ]);
  });

  // Seen on a real GridVis: the second copy of an interval recorded twice can
  // end just over 200ms after the first, and GridVis then returns it again to
  // a request starting where the first one ended.
  it("drops a value repeating the one ecorize left off at", async () => {
    const services = fakeServices();
    services.onGridvis(() =>
      histvalues([
        gridvisValue(
          "2026-02-28T09:00:00.200Z",
          "2026-02-28T10:00:00.203Z",
          362042,
        ),
        gridvisValue(
          "2026-02-28T10:00:00.153Z",
          "2026-02-28T11:00:00.022Z",
          362042,
        ),
      ]),
    );

    await runJob(aMapping({ fetchFrom: "2026-02-28T10:00:00.001Z" }));

    expect(services.reports()).toEqual([
      expect.objectContaining({
        values: [
          {
            startTime: "2026-02-28T10:00:00.153Z",
            endTime: "2026-02-28T11:00:00.022Z",
            value: 362042,
          },
        ],
      }),
    ]);
  });

  it("keeps the next value on a one-second timebase, even with the boundaries shifted", async () => {
    const services = fakeServices();
    services.onGridvis(() =>
      histvalues([
        gridvisValue(
          "2026-02-28T11:00:00.100Z",
          "2026-02-28T11:00:01.100Z",
          230.1,
        ),
      ]),
    );

    await runJob(
      aMapping({
        address: { ...ADDRESS, timebase: 1 },
        fetchFrom: "2026-02-28T11:00:00.300Z",
      }),
    );

    expect(services.reports()).toEqual([
      expect.objectContaining({
        values: [
          {
            startTime: "2026-02-28T11:00:00.300Z",
            endTime: "2026-02-28T11:00:01.100Z",
            value: 230.1,
          },
        ],
      }),
    ]);
  });

  // Seen on a real GridVis: an interrupted hour comes as the interval up to the
  // interruption, the full hour and the remainder after the interruption. None
  // of them repeats another, so all are passed on as they are.
  it("leaves an interrupted interval next to its full hour for ecorize to reject", async () => {
    const services = fakeServices();
    services.onGridvis(() =>
      histvalues([
        gridvisValue(
          "2026-02-28T10:00:00.030Z",
          "2026-02-28T10:13:22.921Z",
          428490,
        ),
        gridvisValue(
          "2026-02-28T10:00:00.030Z",
          "2026-02-28T11:00:00.193Z",
          428490,
        ),
        gridvisValue(
          "2026-02-28T10:13:23.321Z",
          "2026-02-28T11:00:00.203Z",
          428490,
        ),
      ]),
    );

    await runJob(aMapping({ fetchFrom: "2026-02-28T10:00:00.030Z" }));

    expect(services.reports()).toEqual([
      expect.objectContaining({
        values: [
          {
            startTime: "2026-02-28T10:00:00.030Z",
            endTime: "2026-02-28T10:13:22.921Z",
            value: 428490,
          },
          {
            startTime: "2026-02-28T10:00:00.030Z",
            endTime: "2026-02-28T11:00:00.193Z",
            value: 428490,
          },
          {
            startTime: "2026-02-28T10:13:23.321Z",
            endTime: "2026-02-28T11:00:00.203Z",
            value: 428490,
          },
        ],
      }),
    ]);
  });

  it("leaves an interval recorded twice with different values for ecorize to reject", async () => {
    const services = fakeServices();
    services.onGridvis(() =>
      histvalues([
        gridvisValue(
          "2026-02-28T08:00:00.137Z",
          "2026-02-28T09:00:00.137Z",
          317035,
        ),
        gridvisValue(
          "2026-02-28T08:00:00.202Z",
          "2026-02-28T09:00:00.195Z",
          317040,
        ),
      ]),
    );

    await runJob(aMapping({ fetchFrom: "2026-02-28T08:00:00.137Z" }));

    expect(services.reports()).toEqual([
      expect.objectContaining({
        values: [
          expect.objectContaining({ value: 317035 }),
          expect.objectContaining({ value: 317040 }),
        ],
      }),
    ]);
  });

  // Ecorize moves fetchFrom on an empty window too, so the window must be
  // reported however GridVis expresses "nothing recorded".
  it.each([
    ["204 No Content", () => new Response(null, { status: 204 })],
    ["200 with an empty list", () => histvalues([])],
  ])(
    "reports a window GridVis answers with %s as empty",
    async (_, respond) => {
      const services = fakeServices();
      const fetchFrom = before(HOUR_MS);
      services.onGridvis(respond);

      await runJob(aMapping({ fetchFrom: fetchFrom.toISOString() }));

      expect(services.reports()).toEqual([
        expect.objectContaining({
          window: { from: fetchFrom.toISOString(), to: HORIZON.toISOString() },
          status: "in_sync",
          values: [],
        }),
      ]);
    },
  );

  describe("catching up a backlog", () => {
    // Per-minute values, 20 days behind: more than two windows' worth.
    const timebase = 60;
    const windowMs = MAX_VALUES_PER_WINDOW * timebase * 1000;
    const fetchFrom = before(20 * DAY_MS);
    const backlog = () =>
      aMapping({
        address: { ...ADDRESS, timebase },
        fetchFrom: fetchFrom.toISOString(),
      });

    it("fetches windows of at most the value limit that join up and end at the recording delay", async () => {
      const services = fakeServices();

      await runJob(backlog());

      const spans = services.gridvisRequests().map((url) => ({
        start: utcInstant(url.searchParams.get("start")),
        end: utcInstant(url.searchParams.get("end")),
      }));

      expect(spans).toHaveLength(3);
      expect(spans[0]!.start).toBe(fetchFrom.getTime());
      expect(spans.at(-1)!.end).toBe(HORIZON.getTime());
      expect(spans.map(({ start, end }) => end - start)).toEqual([
        windowMs,
        windowMs,
        expect.any(Number) as unknown,
      ]);
      expect(spans.slice(1).map(({ start }) => start)).toEqual(
        spans.slice(0, -1).map(({ end }) => end),
      );
    });

    // Seen on a real GridVis: a window ends on the full minute, but its last
    // value ends a few milliseconds later, and the sub-second offset of the
    // boundaries can shift earlier right there.
    it("clamps the first value of a window onto the last value of the previous one", async () => {
      const services = fakeServices();
      const boundary = fetchFrom.getTime() + windowMs;
      const at = (offsetMs: number) =>
        new Date(boundary + offsetMs).toISOString();
      services.onGridvis((_, index) =>
        histvalues(
          [
            [gridvisValue(at(-MINUTE_MS + 59), at(59), 5225.4)],
            [gridvisValue(at(17), at(MINUTE_MS + 17), 5228.1)],
          ][index] ?? [],
        ),
      );

      await runJob(backlog());

      expect(services.reports()[1]).toEqual(
        expect.objectContaining({
          values: [
            {
              startTime: at(59),
              endTime: at(MINUTE_MS + 17),
              value: 5228.1,
            },
          ],
        }),
      );
    });

    it("starts the next window where the last value ended, not where the window ended", async () => {
      const services = fakeServices();
      const boundary = fetchFrom.getTime() + windowMs;
      const at = (offsetMs: number) =>
        new Date(boundary + offsetMs).toISOString();
      services.onGridvis((_, index) =>
        histvalues(
          index === 0
            ? [gridvisValue(at(-MINUTE_MS + 17), at(17), 5225.4)]
            : [],
        ),
      );

      await runJob(backlog());

      const [, second, third] = services.gridvisRequests();
      expect(utcInstant(second!.searchParams.get("start"))).toBe(boundary + 17);
      // The second window has no values, so the third starts at its end.
      expect(utcInstant(third!.searchParams.get("start"))).toBe(
        boundary + 17 + windowMs,
      );
    });

    it("reports each window as fetched, and only the last one as in sync", async () => {
      const services = fakeServices();

      await runJob(backlog());

      const spans = services.gridvisRequests().map((url) => ({
        from: new Date(utcInstant(url.searchParams.get("start"))).toISOString(),
        to: new Date(utcInstant(url.searchParams.get("end"))).toISOString(),
      }));

      expect(
        services.reports().map((report) => "window" in report && report.window),
      ).toEqual(spans);
      expect(services.reports().map(({ status }) => status)).toEqual([
        "catching_up",
        "catching_up",
        "in_sync",
      ]);
    });

    it("stops once ecorize ignores a window, as a user changed the mapping meanwhile", async () => {
      const services = fakeServices();
      services.onEcorize(() =>
        json({ ingested: 0, skipped: 0, removed: 0, ignored: true }),
      );
      const windowMs = MAX_VALUES_PER_WINDOW * timebase * 1000;

      await runJob(
        aMapping({
          address: { ...ADDRESS, timebase },
          fetchFrom: before(3 * windowMs).toISOString(),
        }),
      );

      expect(services.gridvisRequests()).toHaveLength(1);
      expect(services.reports()).toHaveLength(1);
    });

    // With one job running at a time, an unbounded run would hold the slot
    // for the whole backfill while every other mapping waits.
    it("stops after a run's worth of windows and leaves the rest for the next heartbeat", async () => {
      const services = fakeServices();
      const windowMs = MAX_VALUES_PER_WINDOW * timebase * 1000;
      const fetchFrom = before((MAX_WINDOWS_PER_RUN + 3) * windowMs);

      await runJob(
        aMapping({
          address: { ...ADDRESS, timebase },
          fetchFrom: fetchFrom.toISOString(),
        }),
      );

      expect(services.gridvisRequests()).toHaveLength(MAX_WINDOWS_PER_RUN);
      expect(services.reports()).toHaveLength(MAX_WINDOWS_PER_RUN);
      expect(
        services.reports().every(({ status }) => status === "catching_up"),
      ).toBe(true);
    });

    // fetchFrom only moves when a window is reported. Reporting as soon as
    // a window is fetched means a crash halfway resumes from there instead of
    // refetching the whole backlog.
    it("reports each window before fetching the next", async () => {
      const services = fakeServices();

      await runJob(backlog());

      expect(services.calls.map(({ service }) => service)).toEqual([
        "gridvis",
        "ecorize",
        "gridvis",
        "ecorize",
        "gridvis",
        "ecorize",
      ]);
    });

    // GridVis being down is the connector's problem, reported once by the
    // heartbeat, not something to pin on every mapping.
    it("stops at a window GridVis cannot serve and reports the mapping as failed", async () => {
      const services = fakeServices();
      services.onGridvis((_, index) =>
        index === 1
          ? new Response("Service Unavailable", { status: 503 })
          : histvalues([]),
      );

      await expect(runJob(backlog())).rejects.toThrow("responded with 503");

      expect(services.gridvisRequests()).toHaveLength(2);
      expect(services.reports()).toEqual([
        expect.objectContaining({
          window: expect.objectContaining({
            from: fetchFrom.toISOString(),
          }) as unknown,
        }),
        {
          id: backlog().id,
          revision: 3,
          status: "error_other",
          message: expect.stringMatching(
            / responded with 503: Service Unavailable$/,
          ) as unknown,
        },
      ]);
    });

    // The one failure the mapping's owner can fix from ecorize: the project,
    // device or value it points at is not (or no longer) in GridVis.
    it("reports an address GridVis does not know as not found", async () => {
      const services = fakeServices();
      services.onGridvis(() => new Response("Not Found", { status: 404 }));

      await expect(runJob(backlog())).rejects.toThrow("responded with 404");

      expect(services.reports()).toEqual([
        {
          id: backlog().id,
          revision: 3,
          status: "error_not_found",
          message: expect.stringMatching(
            /\/histvalues\?value=U_Effective&type=L1&.* responded with 404: Not Found$/,
          ) as unknown,
        },
      ]);
    });

    it("reports an answer it cannot make sense of as an error of another kind", async () => {
      const services = fakeServices();
      services.onGridvis(() => json({ unexpected: true }));

      await expect(runJob(backlog())).rejects.toThrow();

      expect(services.reports()).toEqual([
        {
          id: backlog().id,
          revision: 3,
          status: "error_other",
          message: expect.any(String) as unknown,
        },
      ]);
    });

    // Reporting the failure goes through ecorize too; when that is what is
    // down, the failure is still thrown so the scheduler logs it.
    it("still fails the job when the failure report itself is refused", async () => {
      const services = fakeServices();
      services.onGridvis(
        () => new Response("Service Unavailable", { status: 503 }),
      );
      services.onEcorize(() => new Response("Bad Gateway", { status: 502 }));

      await expect(runJob(backlog())).rejects.toThrow("responded with 503");

      expect(services.reports()).toEqual([
        {
          id: backlog().id,
          revision: 3,
          status: "error_other",
          message: expect.stringMatching(
            / responded with 503: Service Unavailable$/,
          ) as unknown,
        },
      ]);
    });

    // Reporting a later window after an earlier one was refused would move
    // fetchFrom past values that were never stored.
    it("stops when ecorize refuses a window rather than reporting past the gap", async () => {
      const services = fakeServices();
      services.onEcorize((report) =>
        "window" in report
          ? json({ code: "CONFLICT", message: "overlap" }, 409)
          : json({ ingested: 0 }),
      );

      await expect(runJob(backlog())).rejects.toThrow("responded with 409");

      expect(services.gridvisRequests()).toHaveLength(1);
      // The refusal would repeat on every run, so it is worth showing.
      expect(services.reports()).toEqual([
        expect.objectContaining({ status: "catching_up" }),
        {
          id: backlog().id,
          revision: 3,
          status: "error_rejected",
          message: expect.stringMatching(
            /\/values responded with 409: \{"code":"CONFLICT","message":"overlap"\}$/,
          ) as unknown,
        },
      ]);
    });

    it("reports that ecorize can't take a window, with the problems it found", async () => {
      const services = fakeServices();
      services.onEcorize((report) =>
        "window" in report
          ? json(
              {
                code: "INVALID_REQUEST",
                message: "The request is invalid.",
                issues: [
                  {
                    path: ["values", 0],
                    message: "Overlaps the interval at values.1.",
                  },
                ],
              },
              400,
            )
          : json({ ingested: 0 }),
      );

      await expect(runJob(backlog())).rejects.toThrow("responded with 400");

      expect(services.reports()).toEqual([
        expect.objectContaining({ status: "catching_up" }),
        {
          id: backlog().id,
          revision: 3,
          status: "error_rejected",
          message: expect.stringMatching(
            /\/values responded with 400: The request is invalid\. values\.0: Overlaps the interval at values\.1\.$/,
          ) as unknown,
        },
      ]);
    });

    it("doesn't log an error when the connector shuts down while the failure is being reported", async () => {
      const services = fakeServices();
      const shutdown = new AbortController();
      const logger = pino({ enabled: false });
      const logError = vi.spyOn(logger, "error");
      services.onGridvis(
        () => new Response("Service Unavailable", { status: 503 }),
      );
      // Like a real `fetch` that is in flight when the signal aborts.
      services.onEcorize(() => {
        shutdown.abort();
        throw shutdown.signal.reason;
      });

      await expect(runJob(backlog(), shutdown.signal, logger)).rejects.toThrow(
        "responded with 503",
      );

      expect(services.reports()).toEqual([
        {
          id: backlog().id,
          revision: 3,
          status: "error_other",
          message: expect.stringMatching(
            / responded with 503: Service Unavailable$/,
          ) as unknown,
        },
      ]);
      expect(logError).not.toHaveBeenCalled();
    });

    it("does not try to tell ecorize that ecorize is down", async () => {
      const services = fakeServices();
      services.onEcorize(() => new Response("Bad Gateway", { status: 502 }));

      await expect(runJob(backlog())).rejects.toThrow("responded with 502");

      expect(services.reports()).toHaveLength(1);
    });
  });

  it("gives up on a GridVis request that takes longer than 5 seconds by default", async () => {
    const services = fakeServices();
    const timeout = new AbortController();
    const timeoutSignal = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValueOnce(timeout.signal);
    const { started, handler } = hangUntilAborted();
    services.onGridvis(handler);

    const running = runJob(aMapping());
    const requestSignal = await started;

    expect(timeoutSignal).toHaveBeenCalledWith(5_000);

    timeout.abort(new DOMException("The operation timed out", "TimeoutError"));

    expect(requestSignal.aborted).toBe(true);
    await expect(running).rejects.toThrow(RequestError);
    expect(services.reports()).toEqual([
      {
        id: aMapping().id,
        revision: 3,
        status: "error_other",
        message: expect.stringMatching(
          / failed: The operation timed out$/,
        ) as unknown,
      },
    ]);
  });

  it("gives up on sending a window to ecorize after 10 seconds", async () => {
    const services = fakeServices();
    const realTimeout = AbortSignal.timeout.bind(AbortSignal);
    const timeout = new AbortController();
    const timeoutSignal = vi
      .spyOn(AbortSignal, "timeout")
      .mockImplementation((ms) =>
        ms === 10_000 ? timeout.signal : realTimeout(ms),
      );
    const { started, handler } = hangUntilAborted();
    services.onEcorize(
      async (_report, _index, signal) => await handler({ signal }),
    );

    const running = runJob(aMapping());
    const requestSignal = await started;

    expect(timeoutSignal).toHaveBeenCalledWith(10_000);

    timeout.abort(new DOMException("The operation timed out", "TimeoutError"));

    expect(requestSignal.aborted).toBe(true);
    await expect(running).rejects.toThrow(
      "POST https://example.com/api/v1/connector/mappings/5b2f8c1e-2c3a-4d5e-9f10-1a2b3c4d5e6f/values failed",
    );
    // Ecorize being unreachable isn't reported to ecorize.
    expect(services.reports()).toHaveLength(1);
  });

  it("abandons the request in flight when the connector shuts down", async () => {
    const services = fakeServices();
    const shutdown = new AbortController();
    const { started, handler } = hangUntilAborted();
    services.onGridvis(handler);

    const running = runJob(aMapping(), shutdown.signal);
    const requestSignal = await started;

    shutdown.abort();

    expect(requestSignal.aborted).toBe(true);
    const error: unknown = await running.catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(RequestError);
    expect((error as RequestError).cause).toMatchObject({ name: "AbortError" });
    expect(services.reports()).toEqual([]);
  });

  it("doesn't log an error when the connector shuts down while a window is being sent", async () => {
    const services = fakeServices();
    const shutdown = new AbortController();
    const logger = pino({ enabled: false });
    const logError = vi.spyOn(logger, "error");
    const { started, handler } = hangUntilAborted();
    services.onEcorize(
      async (_report, _index, signal) => await handler({ signal }),
    );

    const running = runJob(aMapping(), shutdown.signal, logger);
    await started;

    shutdown.abort();

    await expect(running).rejects.toThrow(
      "POST https://example.com/api/v1/connector/mappings/5b2f8c1e-2c3a-4d5e-9f10-1a2b3c4d5e6f/values failed",
    );
    expect(services.reports()).toHaveLength(1);
    expect(logError).not.toHaveBeenCalled();
  });
});

describe("ingestMapping of ids the connector didn't give", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    vi.stubEnv("ECORIZE_URL", "https://example.com");
    vi.stubEnv("ECORIZE_API_KEY", "test-api-key");
    vi.stubEnv("GRIDVIS_URL", "https://example.com");
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("reports the mapping as not found without asking GridVis", async () => {
    const services = fakeServices();

    await runJob(aMapping({ deviceId: "main-meter", channelId: "energy" }));

    expect(services.gridvisRequests()).toEqual([]);
    expect(services.reports()).toEqual([
      {
        id: "5b2f8c1e-2c3a-4d5e-9f10-1a2b3c4d5e6f",
        revision: 3,
        status: "error_not_found",
        message:
          "The ids of the mapping aren't ones of a GridVis value this connector gave: device main-meter, channel energy",
      },
    ]);
  });
});

describe("fetchStart", () => {
  const facts = (
    overrides: Partial<
      Pick<
        Mapping,
        "requestedFrom" | "checkedUntil" | "newestValueAt" | "lastSyncedAt"
      >
    >,
  ) =>
    aMapping({
      requestedFrom: "2026-09-01T00:00:00.000Z",
      ...overrides,
    });

  it("is the start the user chose, before anything was fetched", () => {
    expect(fetchStart(facts({}))).toEqual(new Date("2026-09-01T00:00:00Z"));
  });

  it("is the end of the newest value while values arrive", () => {
    expect(
      fetchStart(
        facts({
          checkedUntil: "2026-11-08T00:00:00.000Z",
          newestValueAt: "2026-11-08T00:00:00.000Z",
          lastSyncedAt: "2026-11-09T00:00:00.000Z",
        }),
      ),
    ).toEqual(new Date("2026-11-08T00:00:00Z"));
  });

  it("is the end of windows without values that end more than a week before they were checked, like old values caught up with", () => {
    expect(
      fetchStart(
        facts({
          checkedUntil: "2026-09-03T00:00:00.000Z",
          lastSyncedAt: "2026-11-09T00:00:00.000Z",
        }),
      ),
    ).toEqual(new Date("2026-09-03T00:00:00Z"));
  });

  it("is a week before windows without values were checked, so values GridVis records late are still fetched", () => {
    expect(
      fetchStart(
        facts({
          checkedUntil: "2026-11-08T00:00:00.000Z",
          newestValueAt: "2026-10-01T00:00:00.000Z",
          lastSyncedAt: "2026-11-09T00:00:00.000Z",
        }),
      ),
    ).toEqual(new Date("2026-11-02T00:00:00Z"));
  });

  // A device was unreachable from Monday, the connector stopped on Thursday and came back weeks later, after GridVis
  // read out the device's values of Monday to Thursday.
  it("fetches the values of before a connector stood still, which GridVis recorded while it did", () => {
    expect(
      fetchStart(
        facts({
          newestValueAt: "2026-11-02T00:00:00.000Z",
          checkedUntil: "2026-11-04T12:00:00.000Z",
          lastSyncedAt: "2026-11-05T12:00:00.000Z",
        }),
      ),
    ).toEqual(new Date("2026-11-02T00:00:00Z"));
  });

  // A device stopped early in a window that ended long before it was checked. ecorize continued from its last value
  // for connectors before version 2, and checked the rest of the window once more.
  it("is the end of a window that ended more than a week before it was checked, also after the newest value", () => {
    expect(
      fetchStart(
        facts({
          checkedUntil: "2026-11-01T00:00:00.000Z",
          newestValueAt: "2026-09-01T01:00:00.000Z",
          lastSyncedAt: "2026-12-01T00:00:00.000Z",
        }),
      ),
    ).toEqual(new Date("2026-11-01T00:00:00Z"));
  });
});
