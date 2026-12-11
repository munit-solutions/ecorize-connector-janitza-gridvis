import type { createGridvisClient } from "./client.js";
import { getHistValueList } from "./sdk/sdk.gen.js";

const nanosecondsToDate = (time: number) =>
  new Date(Math.round(time / 1_000_000));
const utcInstant = (at: Date) => `UTC_${at.getTime().toString()}`;

export const fetchHistvalues = async (
  {
    client,
    timeoutMs,
  }: {
    client: ReturnType<typeof createGridvisClient>;
    timeoutMs: number;
  },
  address: {
    pname: string;
    devid: number;
    value: string;
    type: string;
    timebase: number;
    // GridVis keeps the values it records itself apart from those it reads out of the device, and only returns the ones
    // asked for. Without the flag, like from an ecorize that doesn't send it yet, it returns the ones read out.
    online: boolean;
  },
  { from, to }: { from: Date; to: Date },
) => {
  const { data } = await getHistValueList({
    client,
    throwOnError: true,
    signal: AbortSignal.timeout(timeoutMs),

    path: { pname: address.pname, devid: address.devid },
    query: {
      value: address.value,
      type: address.type,
      timebase: address.timebase,
      online: address.online,
      start: utcInstant(from),
      end: utcInstant(to),
    },
  });

  if (!data) {
    return [];
  }

  return data.values.map(({ startTime, endTime, avg }) => ({
    startTime: nanosecondsToDate(startTime),
    endTime: nanosecondsToDate(endTime),
    value: avg,
  }));
};
