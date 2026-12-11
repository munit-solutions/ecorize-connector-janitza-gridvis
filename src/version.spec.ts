import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CONNECTOR_NAME, CONNECTOR_VERSION } from "./version.js";

const packageJson = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("../package.json", import.meta.url)),
    "utf8",
  ),
) as { name: string; version: string };

describe("CONNECTOR_VERSION", () => {
  it("matches package.json so the version reported on the heartbeat cannot drift", () => {
    expect(CONNECTOR_VERSION).toBe(packageJson.version);
  });
});

describe("CONNECTOR_NAME", () => {
  it("matches package.json so the software reported on the heartbeat cannot drift", () => {
    expect(CONNECTOR_NAME).toBe(packageJson.name);
  });
});
