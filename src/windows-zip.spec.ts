import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { windowsZipFileName } from "./windows-zip.js";

const readConnectorFile = (path: string) =>
  readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), "utf8");

describe("windowsZipFileName", () => {
  it("is the name Dockerfile.windows builds the zip under, so the download links in the web app work", () => {
    expect(readConnectorFile("Dockerfile.windows")).toContain(
      `"/out/${windowsZipFileName("${version}")}"`,
    );
  });

  it("is the name the installation instructions refer to", () => {
    expect(readConnectorFile("windows/README.md")).toContain(
      windowsZipFileName("<version>"),
    );
  });
});
