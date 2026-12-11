import { describe, expect, it } from "vitest";
import { deviceId, gridvisAddress, valueId } from "./ids.js";

const address = {
  pname: "Werk Süd",
  devid: 12,
  value: "PowerActive",
  type: "SUM13",
  timebase: 900,
  online: true,
};

const idsOf = (value: typeof address) => ({
  deviceId: deviceId(value),
  channelId: valueId(value),
});

// An id of the given fields, of any format version.
const rawId = (...fields: unknown[]) =>
  Buffer.from(JSON.stringify(fields)).toString("base64url");

describe("gridvisAddress", () => {
  it("reads the value back from the ids of its device and itself", () => {
    expect(gridvisAddress(idsOf(address))).toEqual(address);
  });

  it("rejects an id of a device as the id of a value", () => {
    expect(
      gridvisAddress({
        deviceId: deviceId(address),
        channelId: deviceId(address),
      }),
    ).toBeUndefined();
  });

  it("rejects ids of another format version", () => {
    expect(
      gridvisAddress({
        deviceId: rawId(2, address.pname, address.devid),
        channelId: rawId(2, "PowerActive", "SUM13", 900, true),
      }),
    ).toBeUndefined();
  });

  it("rejects ids that aren't ids of the connector", () => {
    expect(
      gridvisAddress({ deviceId: "main-meter", channelId: "energy" }),
    ).toBeUndefined();
  });

  it.each([
    ["a device number of 0", { devid: 0 }],
    ["a device number that isn't whole", { devid: 1.5 }],
    ["a timebase of 0", { timebase: 0 }],
    ["a negative timebase", { timebase: -900 }],
    ["a timebase that isn't whole", { timebase: 0.5 }],
  ])("rejects %s", (_, change) => {
    expect(gridvisAddress(idsOf({ ...address, ...change }))).toBeUndefined();
  });
});
