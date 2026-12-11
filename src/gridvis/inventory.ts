import type {
  ConnectorInventory,
  InventoryChannel,
  InventoryDevice,
  InventoryGroup,
  InventorySchema,
} from "../ecorize/sdk/types.gen.js";
import { deviceId, projectId, valueId } from "./ids.js";

/** A GridVis project, with its devices and the values each device has a history of, as GridVis lists them. */
export interface GridvisProject {
  name: string;
  devices: {
    id: number;
    name: string;
    values: {
      valueType: {
        /** Like `ActiveEnergy`. */
        value: string;
        /** The value type in the language of GridVis, like `Wirkenergie`. */
        valueName: string;
        /** Like `SUM13`. */
        type: string;
        /** The phase or channel in the language of GridVis, like `Summe L1-L3`. */
        typeName: string;
        unit: string;
      };
      /** The length of the intervals of the history, in seconds. 0 when GridVis only has the current value. */
      timebase: number;
      /** Whether GridVis records the value itself, rather than reading it out of the device. */
      online: boolean;
    }[];
  }[];
}

// The longest cadence in seconds ecorize takes.
const MAX_CADENCE_SECONDS = 2_147_483_647;
// The longest ids, names and units ecorize takes, in characters, see `InventoryId`, `InventoryGroup` and
// `InventoryChannel` of v1 of its API.
const MAX_ID_LENGTH = 512;
const MAX_NAME_LENGTH = 512;
const MAX_UNIT_LENGTH = 64;

/** A project, device or value of GridVis the inventory leaves out, as ecorize can't take it, and why. */
export interface LeftOutOfInventory {
  project: string;
  device?: number;
  value?: { value: string; type: string; timebase: number; online: boolean };
  problem: string;
}

// What is too long of an id, a name and a unit for ecorize to take, if anything.
const tooLong = ({
  id,
  name,
  unit,
}: {
  id: string;
  name: string;
  unit?: string;
}) =>
  id.length > MAX_ID_LENGTH
    ? `Its id would be longer than ${MAX_ID_LENGTH} characters.`
    : name.length > MAX_NAME_LENGTH
      ? `Its name is longer than ${MAX_NAME_LENGTH} characters.`
      : unit !== undefined && unit.length > MAX_UNIT_LENGTH
        ? `Its unit is longer than ${MAX_UNIT_LENGTH} characters.`
        : undefined;

export const GRIDVIS_INVENTORY_SCHEMA = {
  groupKinds: {
    project: { label: { en: "Project", de: "Projekt" } },
  },
  deviceAttributes: [
    {
      key: "deviceId",
      label: { en: "Device ID", de: "Geräte-ID" },
      type: "number",
    },
  ],
  channelAttributes: [
    {
      key: "valueType",
      label: { en: "Value type", de: "Werttyp" },
      type: "string",
    },
    { key: "phase", label: { en: "Phase", de: "Phase" }, type: "string" },
    {
      key: "online",
      label: { en: "Online recording", de: "Online-Aufzeichnung" },
      type: "boolean",
    },
    // How far apart the values are: the length of the intervals of the history.
    {
      key: "timebase",
      label: { en: "Timebase", de: "Zeitbasis" },
      type: "duration",
    },
  ],
} satisfies InventorySchema;

/**
 * The inventory of the GridVis projects: a group for each project, a device for each of its devices, and a channel for
 * each value with a history, read out of the device or recorded by GridVis itself (online), whose timebase is its
 * cadence and one of its attributes. Values with a timebase of 0 only have a current value, which can't be imported, so they're left out, like
 * values whose timebase isn't a whole number of seconds a cadence can hold, which GridVis doesn't give. The names are GridVis's own, also when they are empty, and a channel is named by its value type and phase.
 * GridVis may list a project, a device or a value twice, so they are merged by their ids.
 *
 * ecorize takes no inventory with an id, a name or a unit longer than it takes, so a project or device with one is left
 * out with what it holds, and a value with one is left out, which `leftOut` is told of, rather than sending none.
 *
 * It is the inventory ecorize built from what connectors before version 2 sent, checked against the same fixture, so
 * mappings keep referring to the same devices and channels when a connector is updated.
 */
export function gridvisInventory(
  projects: GridvisProject[],
  leftOut?: (item: LeftOutOfInventory) => void,
): ConnectorInventory {
  const groups = new Map<string, InventoryGroup>();
  const devices = new Map<string, InventoryDevice>();
  const channels = new Map<string, InventoryChannel>();
  // What was left out, so what GridVis lists twice is told once.
  const leftOutKeys = new Set<string>();
  const leaveOut = (item: LeftOutOfInventory) => {
    const key = JSON.stringify([item.project, item.device, item.value]);
    if (leftOutKeys.has(key)) return;
    leftOutKeys.add(key);
    leftOut?.(item);
  };
  for (const project of projects) {
    const groupId = projectId(project.name);
    const projectProblem = tooLong({ id: groupId, name: project.name });
    if (projectProblem) {
      leaveOut({ project: project.name, problem: projectProblem });
      continue;
    }
    if (!groups.has(groupId))
      groups.set(groupId, {
        id: groupId,
        parentId: null,
        kind: "project",
        name: project.name,
      });

    for (const device of project.devices) {
      const id = deviceId({ pname: project.name, devid: device.id });
      const deviceProblem = tooLong({ id, name: device.name });
      if (deviceProblem) {
        leaveOut({
          project: project.name,
          device: device.id,
          problem: deviceProblem,
        });
        continue;
      }
      if (!devices.has(id))
        devices.set(id, {
          id,
          groupId,
          name: device.name,
          attributes: { deviceId: device.id },
        });

      for (const { valueType, timebase, online } of device.values) {
        if (
          !Number.isInteger(timebase) ||
          timebase <= 0 ||
          timebase > MAX_CADENCE_SECONDS
        )
          continue;
        const channelId = valueId({
          value: valueType.value,
          type: valueType.type,
          timebase,
          online,
        });
        const name = `${valueType.valueName} ${valueType.typeName}`;
        const unit = valueType.unit.trim() === "" ? undefined : valueType.unit;
        const valueProblem = tooLong({
          id: channelId,
          name,
          ...(unit === undefined ? {} : { unit }),
        });
        if (valueProblem) {
          leaveOut({
            project: project.name,
            device: device.id,
            value: {
              value: valueType.value,
              type: valueType.type,
              timebase,
              online,
            },
            problem: valueProblem,
          });
          continue;
        }
        const key = JSON.stringify([id, channelId]);
        if (!channels.has(key))
          channels.set(key, {
            deviceId: id,
            id: channelId,
            name,
            ...(unit === undefined ? {} : { unit }),
            // New values are expected at the timebase, as ecorize did before channels told their cadence.
            cadenceSeconds: timebase,
            // GridVis records or reads out the values of a device.
            dataOrigin: "measured",
            attributes: {
              valueType: valueType.valueName,
              phase: valueType.typeName,
              online,
              timebase,
            },
          });
      }
    }
  }
  return {
    schema: GRIDVIS_INVENTORY_SCHEMA,
    groups: [...groups.values()],
    devices: [...devices.values()],
    channels: [...channels.values()],
  };
}
