/**
 * The ids the connector gives GridVis projects, devices and values in its inventory. ecorize refers to devices and
 * channels by them, and hands them back with every mapping, so the id of the same thing must never change: they are the
 * ids ecorize built from what connectors before version 2 sent, which keep their mappings when they're updated.
 *
 * An id is the base64url text, without padding, of a JSON array: the version of the id format, then what addresses the
 * project or device in GridVis, or the value within its device, exactly as GridVis returns it.
 */

// The version of the id format, the first element of every id, so the format can change later and the ids handed out
// before can still be read.
const ID_FORMAT = 1;

const encodeId = (...fields: (string | number | boolean)[]) =>
  Buffer.from(JSON.stringify([ID_FORMAT, ...fields])).toString("base64url");

/** The id of the group of a project: `[1, pname]`. */
export const projectId = (pname: string) => encodeId(pname);

/** The id of a device of a project: `[1, pname, devid]`. */
export const deviceId = ({ pname, devid }: { pname: string; devid: number }) =>
  encodeId(pname, devid);

/**
 * The id of a value of a device: `[1, value, type, timebase, online]`. A value GridVis records itself (online) is another
 * channel than the same value read out of the device, as GridVis keeps their histories apart.
 */
export const valueId = ({
  value,
  type,
  timebase,
  online,
}: {
  value: string;
  type: string;
  timebase: number;
  online: boolean;
}) => encodeId(value, type, timebase, online);

/** Where GridVis keeps the history of a value. */
export interface GridvisAddress {
  /** The name of the project. */
  pname: string;
  /** The number of the device within the project. */
  devid: number;
  /** The value type, like `ActiveEnergy`. */
  value: string;
  /** The phase or channel of the value, like `SUM13`. */
  type: string;
  /** The length of the intervals of the history, in seconds. */
  timebase: number;
  /** Whether GridVis records the value itself, rather than reading it out of the device. */
  online: boolean;
}

// The fields of an id of this format, or undefined for any other id.
const decodeId = (id: string): unknown[] | undefined => {
  try {
    const decoded: unknown = JSON.parse(
      Buffer.from(id, "base64url").toString("utf8"),
    );
    return Array.isArray(decoded) && decoded[0] === ID_FORMAT
      ? decoded.slice(1)
      : undefined;
  } catch {
    return undefined;
  }
};

/**
 * The GridVis value a mapping's device and channel ids address, or undefined when they aren't ids the connector gave.
 * GridVis numbers devices from 1, and the inventory only has values with a history, whose timebase is at least a second.
 */
export function gridvisAddress({
  deviceId,
  channelId,
}: {
  deviceId: string;
  channelId: string;
}): GridvisAddress | undefined {
  const device = decodeId(deviceId);
  const channel = decodeId(channelId);
  if (device?.length !== 2 || channel?.length !== 4) return undefined;

  const [pname, devid] = device;
  const [value, type, timebase, online] = channel;
  if (
    typeof pname !== "string" ||
    typeof devid !== "number" ||
    !Number.isSafeInteger(devid) ||
    devid <= 0 ||
    typeof value !== "string" ||
    typeof type !== "string" ||
    typeof timebase !== "number" ||
    !Number.isSafeInteger(timebase) ||
    timebase <= 0 ||
    typeof online !== "boolean"
  )
    return undefined;

  return { pname, devid, value, type, timebase, online };
}
