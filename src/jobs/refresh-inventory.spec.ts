import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ValueDescriptionEnt } from "../gridvis/sdk/types.gen.js";
import { refreshInventory } from "./refresh-inventory.js";
import { gridvisInventory } from "../gridvis/inventory.js";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

// A value as GridVis' history endpoint describes it, recorded by GridVis itself (online) or read out of the device.
const gridvisValue = (
  value: ValueDescriptionEnt["valueType"]["value"],
  type: ValueDescriptionEnt["valueType"]["type"],
  timebase: number,
  labels: { valueName: string; unit: string; online: boolean },
): ValueDescriptionEnt => ({
  id: 1,
  online: labels.online,
  timebase,
  valueType: {
    value,
    type,
    valueName: labels.valueName,
    typeName: type,
    unit: labels.unit,
  },
});

interface Push {
  status: string;
  inventory?: {
    name: string;
    devices: {
      id: number;
      name: string;
      values: { valueType: { value: string }; timebase: number }[];
    }[];
  }[];
}

type GridvisHandler = (url: URL) => Response;
type EcorizeHandler = (signal: AbortSignal) => Response | Promise<Response>;

// Stands in for both services behind the global `fetch`, on the same origin
// but under the paths each client addresses, and records what was asked.
const fakeServices = () => {
  const gridvisRequests: URL[] = [];
  const pushes: Push[] = [];
  let gridvis: GridvisHandler = () =>
    new Response("Not Found", { status: 404 });
  let ecorize: EcorizeHandler = () => json({ connectorId: "connector-1" });

  vi.stubGlobal(
    "fetch",
    async (
      input: Request | string | URL,
      init?: RequestInit,
    ): Promise<Response> => {
      const request = input instanceof Request ? input : new Request(input);
      const url = new URL(request.url);
      const signal = init?.signal ?? request.signal;
      // The inventory, or that discovering it failed.
      const isPush =
        (request.method === "PUT" &&
          url.pathname === "/api/v1/connector/inventory") ||
        (request.method === "POST" &&
          url.pathname === "/api/v1/connector/inventory/errors");

      // Recorded before the abort check, so pushes attempted after a shutdown
      // show up too.
      if (isPush)
        pushes.push(
          (request.method === "PUT"
            ? { status: "successful", inventory: await request.json() }
            : await request.json()) as Push,
        );

      if (signal.aborted) throw signal.reason;

      if (url.pathname.startsWith("/rest/")) {
        gridvisRequests.push(url);
        return gridvis(url);
      }

      if (isPush) return await ecorize(signal);

      throw new Error(`Unexpected request ${request.method} ${request.url}`);
    },
  );

  return {
    gridvisRequests,
    pushes,
    onGridvis: (handler: GridvisHandler) => {
      gridvis = handler;
    },
    onEcorize: (handler: EcorizeHandler) => {
      ecorize = handler;
    },
  };
};

// Serves a GridVis with the given projects, keyed by project name, then by
// device id.
const routedGridvis =
  (
    projects: Record<
      string,
      { id: number; name: string; values: ValueDescriptionEnt[] }[]
    >,
  ): GridvisHandler =>
  (url) => {
    const path = decodeURIComponent(url.pathname);

    if (path === "/rest/1/projects")
      return json({ project: Object.keys(projects).map((name) => ({ name })) });

    const devices = /^\/rest\/1\/projects\/([^/]+)\/devices$/.exec(path);
    if (devices)
      return json({
        device: projects[devices[1]!]!.map(({ id, name }) => ({ id, name })),
      });

    const values =
      /^\/rest\/1\/projects\/([^/]+)\/devices\/(\d+)\/hist\/values$/.exec(path);
    if (values)
      return json({
        value: projects[values[1]!]!.find(({ id }) => id === Number(values[2]))!
          .values,
      });

    return new Response("Not Found", { status: 404 });
  };

const runJob = async (
  signal = new AbortController().signal,
  logger = pino({ enabled: false }),
) => await refreshInventory().run(logger, signal);

describe("refreshInventory", () => {
  beforeEach(() => {
    vi.stubEnv("ECORIZE_URL", "https://example.com");
    vi.stubEnv("ECORIZE_API_KEY", "test-api-key");
    vi.stubEnv("GRIDVIS_URL", "https://example.com");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("is keyed so the scheduler runs one refresh at a time", () => {
    expect(refreshInventory().key).toBe("refresh-inventory");
  });

  it("walks every project and device and pushes their values to ecorize", async () => {
    const services = fakeServices();
    services.onGridvis(
      routedGridvis({
        Factory: [
          {
            id: 1,
            name: "Main incomer",
            values: [
              gridvisValue("U_Effective", "L1", 900, {
                valueName: "Spannung effektiv",
                unit: "V",
                online: false,
              }),
              gridvisValue("U_Effective", "L1", 60, {
                valueName: "Spannung effektiv",
                unit: "V",
                online: true,
              }),
            ],
          },
          {
            id: 2,
            name: "Compressor",
            values: [
              gridvisValue("PowerActive", "SUM13", 900, {
                valueName: "Wirkleistung",
                unit: "W",
                online: false,
              }),
            ],
          },
        ],
        Warehouse: [{ id: 1, name: "Lighting", values: [] }],
      }),
    );

    await runJob();

    expect(services.pushes).toEqual([
      {
        status: "successful",
        // The inventory the connector builds of the projects GridVis lists.
        inventory: gridvisInventory([
          {
            name: "Factory",
            devices: [
              {
                id: 1,
                name: "Main incomer",
                values: [
                  {
                    valueType: {
                      value: "U_Effective",
                      valueName: "Spannung effektiv",
                      type: "L1",
                      typeName: "L1",
                      unit: "V",
                    },
                    timebase: 900,
                    online: false,
                  },
                  {
                    valueType: {
                      value: "U_Effective",
                      valueName: "Spannung effektiv",
                      type: "L1",
                      typeName: "L1",
                      unit: "V",
                    },
                    timebase: 60,
                    online: true,
                  },
                ],
              },
              {
                id: 2,
                name: "Compressor",
                values: [
                  {
                    valueType: {
                      value: "PowerActive",
                      valueName: "Wirkleistung",
                      type: "SUM13",
                      typeName: "SUM13",
                      unit: "W",
                    },
                    timebase: 900,
                    online: false,
                  },
                ],
              },
            ],
          },
          {
            name: "Warehouse",
            devices: [{ id: 1, name: "Lighting", values: [] }],
          },
        ]),
      },
    ]);
  });

  it("asks GridVis for each device's values under its own project", async () => {
    const services = fakeServices();
    services.onGridvis(
      routedGridvis({
        "Plant A": [{ id: 7, name: "Meter", values: [] }],
        "Plant B": [{ id: 7, name: "Meter", values: [] }],
      }),
    );

    await runJob();

    expect(
      services.gridvisRequests.map(({ pathname }) =>
        decodeURIComponent(pathname),
      ),
    ).toEqual([
      "/rest/1/projects",
      "/rest/1/projects/Plant A/devices",
      "/rest/1/projects/Plant A/devices/7/hist/values",
      "/rest/1/projects/Plant B/devices",
      "/rest/1/projects/Plant B/devices/7/hist/values",
    ]);
  });

  it("pushes an empty inventory when GridVis has no projects", async () => {
    const services = fakeServices();
    services.onGridvis(routedGridvis({}));

    await runJob();

    expect(services.pushes).toEqual([
      { status: "successful", inventory: gridvisInventory([]) },
    ]);
  });

  it("pushes the rest of the inventory without what ecorize can't take, warning of it", async () => {
    const services = fakeServices();
    const long = "Einspeisung ".repeat(43);
    const devices = [
      { id: 1, name: long, values: [] },
      { id: 2, name: "Kompressor", values: [] },
    ];
    services.onGridvis(routedGridvis({ Factory: devices }));
    const logger = pino({ enabled: false });
    const warn = vi.spyOn(logger, "warn");

    await runJob(undefined, logger);

    expect(services.pushes).toEqual([
      {
        status: "successful",
        inventory: gridvisInventory([
          { name: "Factory", devices: [devices[1]!] },
        ]),
      },
    ]);
    expect(warn).toHaveBeenCalledWith(
      {
        project: "Factory",
        device: 1,
        problem: "Its name is longer than 512 characters.",
      },
      "Left out of the inventory, as ecorize can't take it",
    );
  });

  // A partial inventory would make ecorize forget the devices it left out.
  it("reports a failure instead of a partial inventory when GridVis fails part way through", async () => {
    const services = fakeServices();
    const factory = routedGridvis({
      Factory: [{ id: 1, name: "Main incomer", values: [] }],
    });
    services.onGridvis((url) =>
      url.pathname.endsWith("/hist/values")
        ? new Response("Service Unavailable", { status: 503 })
        : factory(url),
    );

    await expect(runJob()).rejects.toThrow(
      "GET https://example.com/rest/1/projects/Factory/devices/1/hist/values responded with 503",
    );

    expect(services.pushes).toEqual([
      {
        status: "error_connection_failed",
        message: expect.stringMatching(
          / responded with 503: Service Unavailable$/,
        ) as unknown,
      },
    ]);
  });

  it("reports a failed authentication when GridVis rejects the credentials", async () => {
    const services = fakeServices();
    services.onGridvis(() => new Response("Unauthorized", { status: 401 }));

    await expect(runJob()).rejects.toThrow(
      "GET https://example.com/rest/1/projects responded with 401",
    );

    expect(services.pushes).toEqual([
      {
        status: "error_auth_failed",
        message:
          "GET https://example.com/rest/1/projects responded with 401: Unauthorized",
      },
    ]);
  });

  it("reports other errors when GridVis answers with an unexpected body", async () => {
    const services = fakeServices();
    services.onGridvis((url) =>
      url.pathname.endsWith("/devices")
        ? json({})
        : json({ project: [{ name: "Factory" }] }),
    );

    await expect(runJob()).rejects.toThrow("is not iterable");

    expect(services.pushes).toEqual([
      { status: "error_other", message: expect.any(String) as unknown },
    ]);
  });

  it("fails with the original error when ecorize refuses both the inventory and the failure report", async () => {
    const services = fakeServices();
    services.onGridvis(routedGridvis({}));
    services.onEcorize(() => new Response("Bad Gateway", { status: 502 }));

    await expect(runJob()).rejects.toThrow(
      "PUT https://example.com/api/v1/connector/inventory responded with 502",
    );

    expect(services.pushes).toEqual([
      { status: "successful", inventory: gridvisInventory([]) },
      // ecorize's failure, not GridVis's.
      {
        status: "error_other",
        message:
          "PUT https://example.com/api/v1/connector/inventory responded with 502: Bad Gateway",
      },
    ]);
  });

  it("reports that ecorize rejected the inventory, with the problems it found, not as a failure of GridVis", async () => {
    const services = fakeServices();
    services.onGridvis(routedGridvis({}));
    services.onEcorize(() =>
      services.pushes.length > 1
        ? new Response(null, { status: 204 })
        : json(
            {
              code: "INVALID_REQUEST",
              message: "The request is invalid.",
              issues: [{ path: ["schema"], message: "Invalid input" }],
            },
            400,
          ),
    );

    await expect(runJob()).rejects.toThrow(
      "PUT https://example.com/api/v1/connector/inventory responded with 400",
    );

    expect(services.pushes).toEqual([
      { status: "successful", inventory: gridvisInventory([]) },
      {
        status: "error_other",
        message:
          "PUT https://example.com/api/v1/connector/inventory responded with 400: The request is invalid. schema: Invalid input",
      },
    ]);
  });

  it("gives up on a GridVis request after 5 seconds", async () => {
    const services = fakeServices();
    services.onGridvis(routedGridvis({}));
    const timeoutSignal = vi.spyOn(AbortSignal, "timeout");

    await runJob();

    expect(timeoutSignal).toHaveBeenCalledWith(5_000);
  });

  it("gives up on pushing to ecorize after 10 seconds and reports the failure", async () => {
    const services = fakeServices();
    const realTimeout = AbortSignal.timeout.bind(AbortSignal);
    const timeout = new AbortController();
    const timeoutSignal = vi
      .spyOn(AbortSignal, "timeout")
      .mockImplementation((ms) =>
        ms === 10_000 ? timeout.signal : realTimeout(ms),
      );
    const pushStarted = Promise.withResolvers<AbortSignal>();
    services.onGridvis(routedGridvis({}));
    services.onEcorize(async (signal) => {
      if (services.pushes.length > 1)
        return json({ connectorId: "connector-1" });

      // Never answers, so the only way out is the request's signal.
      pushStarted.resolve(signal);
      return await new Promise<Response>((_resolve, reject) => {
        signal.addEventListener("abort", () => {
          // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
          reject(signal.reason);
        });
      });
    });

    const running = runJob();
    const requestSignal = await pushStarted.promise;

    expect(timeoutSignal).toHaveBeenCalledWith(10_000);

    // Only the push times out, the failure report gets a timeout of its own.
    timeoutSignal.mockRestore();
    timeout.abort(new DOMException("The operation timed out", "TimeoutError"));

    expect(requestSignal.aborted).toBe(true);
    await expect(running).rejects.toThrow(
      "PUT https://example.com/api/v1/connector/inventory failed",
    );
    expect(services.pushes).toEqual([
      { status: "successful", inventory: gridvisInventory([]) },
      {
        status: "error_other",
        message:
          "PUT https://example.com/api/v1/connector/inventory failed: The operation timed out",
      },
    ]);
  });

  it("stops discovering when the connector shuts down", async () => {
    const services = fakeServices();
    const shutdown = new AbortController();
    shutdown.abort();
    services.onGridvis(routedGridvis({}));

    await expect(runJob(shutdown.signal)).rejects.toThrow(
      "GET https://example.com/rest/1/projects failed",
    );

    expect(services.gridvisRequests).toEqual([]);
  });

  it("doesn't report a failure when the connector shuts down part way through", async () => {
    const services = fakeServices();
    const shutdown = new AbortController();
    const factory = routedGridvis({
      Factory: [{ id: 1, name: "Main incomer", values: [] }],
    });
    // Like a real `fetch` that is in flight when the signal aborts.
    services.onGridvis((url) => {
      if (!url.pathname.endsWith("/hist/values")) return factory(url);

      shutdown.abort();
      throw shutdown.signal.reason;
    });

    await expect(runJob(shutdown.signal)).rejects.toThrow(
      "GET https://example.com/rest/1/projects/Factory/devices/1/hist/values failed",
    );

    expect(services.pushes).toEqual([]);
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

    await expect(runJob(shutdown.signal, logger)).rejects.toThrow(
      "GET https://example.com/rest/1/projects responded with 503",
    );

    expect(services.pushes).toEqual([
      {
        status: "error_connection_failed",
        message: expect.stringMatching(
          / responded with 503: Service Unavailable$/,
        ) as unknown,
      },
    ]);
    expect(logError).not.toHaveBeenCalled();
  });
});
