import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { deviceId, projectId, valueId } from "./ids.js";
import type { ConnectorInventory } from "../ecorize/sdk/types.gen.js";
import {
  gridvisInventory,
  type GridvisProject,
  type LeftOutOfInventory,
} from "./inventory.js";

// A GridVis inventory and the inventory ecorize built from it for connectors before version 2, which the backend checks
// its own conversion against.
const fixture = JSON.parse(
  readFileSync(
    new URL("./__fixtures__/inventory-before-version-2.json", import.meta.url),
    "utf8",
  ),
) as { gridvis: GridvisProject[]; inventory: ConnectorInventory };

describe("the inventory of GridVis", () => {
  // The mappings of a connector refer to its devices and channels by their ids, so an updated connector must build the
  // inventory ecorize built before.
  it("is the inventory ecorize built from what connectors before version 2 sent", () => {
    expect(gridvisInventory(fixture.gridvis)).toEqual(fixture.inventory);
  });

  it("gives projects, devices and values the ids ecorize gave them", () => {
    expect(projectId("Energiezentrale")).toBe("WzEsIkVuZXJnaWV6ZW50cmFsZSJd");
    expect(deviceId({ pname: "Energiezentrale", devid: 1 })).toBe(
      "WzEsIkVuZXJnaWV6ZW50cmFsZSIsMV0",
    );
    expect(
      valueId({
        value: "ActiveEnergy",
        type: "SUM13",
        timebase: 900,
        online: true,
      }),
    ).toBe("WzEsIkFjdGl2ZUVuZXJneSIsIlNVTTEzIiw5MDAsdHJ1ZV0");
  });

  describe("what ecorize can't take", () => {
    const value = (
      valueName: string,
      unit = "Wh",
    ): GridvisProject["devices"][number]["values"][number] => ({
      valueType: {
        value: "ActiveEnergy",
        valueName,
        type: "SUM13",
        typeName: "Summe L1-L3",
        unit,
      },
      timebase: 900,
      online: false,
    });
    const device = (
      id: number,
      name: string,
      values = [value("Wirkenergie")],
    ) => ({ id, name, values });
    const inventoryOf = (projects: GridvisProject[]) => {
      const leftOut: LeftOutOfInventory[] = [];
      const inventory = gridvisInventory(projects, (item) => {
        leftOut.push(item);
      });
      return { inventory, leftOut };
    };

    it("leaves out a project whose ids would be too long, with its devices and values, telling it once", () => {
      const long = "Werk ".repeat(80);
      const projects = [
        { name: long, devices: [device(1, "Einspeisung")] },
        { name: "Energiezentrale", devices: [device(1, "Einspeisung")] },
        { name: long, devices: [device(2, "Kompressor")] },
      ];

      const { inventory, leftOut } = inventoryOf(projects);

      expect(inventory).toEqual(gridvisInventory([projects[1]!]));
      expect(leftOut).toEqual([
        {
          project: long,
          problem: "Its id would be longer than 512 characters.",
        },
      ]);
    });

    it("leaves out a device whose name is too long, with its values", () => {
      const long = "Einspeisung ".repeat(43);
      const { inventory, leftOut } = inventoryOf([
        {
          name: "Energiezentrale",
          devices: [device(1, long), device(2, "Kompressor")],
        },
      ]);

      expect(inventory.devices.map(({ name }) => name)).toEqual(["Kompressor"]);
      expect(inventory.channels).toHaveLength(1);
      expect(leftOut).toEqual([
        {
          project: "Energiezentrale",
          device: 1,
          problem: "Its name is longer than 512 characters.",
        },
      ]);
    });

    it("leaves out a value whose name or unit is too long", () => {
      const { inventory, leftOut } = inventoryOf([
        {
          name: "Energiezentrale",
          devices: [
            device(1, "Einspeisung", [
              { ...value("Wirkenergie ".repeat(43)), timebase: 60 },
              { ...value("Wirkenergie", "kWh ".repeat(17)), timebase: 3600 },
              value("Wirkenergie"),
            ]),
          ],
        },
      ]);

      expect(
        inventory.channels.map(({ attributes }) => attributes?.timebase),
      ).toEqual([900]);
      expect(leftOut).toEqual([
        {
          project: "Energiezentrale",
          device: 1,
          value: {
            value: "ActiveEnergy",
            type: "SUM13",
            timebase: 60,
            online: false,
          },
          problem: "Its name is longer than 512 characters.",
        },
        {
          project: "Energiezentrale",
          device: 1,
          value: {
            value: "ActiveEnergy",
            type: "SUM13",
            timebase: 3600,
            online: false,
          },
          problem: "Its unit is longer than 64 characters.",
        },
      ]);
    });
  });
});
