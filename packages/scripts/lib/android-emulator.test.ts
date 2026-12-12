import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";

import type { ReadyInputs } from "./android-emulator.ts";
import {
  avdProcesses,
  EMULATOR_FLAGS,
  readyProblems,
  readySnapshotName,
  recordEmulator,
  removeEmulator,
  sdkProperty,
} from "./android-emulator.ts";

const INPUTS: ReadyInputs = {
  apkSha256: "a".repeat(64),
  emulatorRevision: "37.3.10",
  imageRevision: "7",
  flags: EMULATOR_FLAGS,
};

describe("readySnapshotName", () => {
  it("names the snapshot by a 12-character key", () => {
    expect(readySnapshotName(INPUTS)).toMatch(/^zotlit-ready-[0-9a-f]{12}$/);
    expect(readySnapshotName({ ...INPUTS })).toBe(readySnapshotName(INPUTS));
  });

  it.each([
    { apkSha256: "b".repeat(64) },
    { emulatorRevision: "37.3.11" },
    { imageRevision: "8" },
    { flags: [...EMULATOR_FLAGS, "-no-boot-anim"] },
  ])("gives a new name when an input changes: %o", (change) => {
    expect(readySnapshotName({ ...INPUTS, ...change })).not.toBe(
      readySnapshotName(INPUTS),
    );
  });
});

describe("sdkProperty", () => {
  const SOURCE = [
    "Pkg.Desc=System Image arm64-v8a with Google APIs.",
    "Pkg.Revision=7",
    "Pkg.Dependencies=emulator#35.4.9",
    "image.sysdir.1 = system-images/android-36/google_apis/arm64-v8a/",
  ].join("\n");

  it("reads the value of a key", () => {
    expect(sdkProperty(SOURCE, "Pkg.Revision")).toBe("7");
    expect(sdkProperty(SOURCE, "image.sysdir.1")).toBe(
      "system-images/android-36/google_apis/arm64-v8a/",
    );
  });

  it("fails for a missing key", () => {
    expect(() => sdkProperty(SOURCE, "Pkg.BuildId")).toThrow(
      "The file has no Pkg.BuildId",
    );
  });
});

describe("readyProblems", () => {
  const NAME = "zotlit-ready-0123456789ab";
  const LOADED = `INFO | Loading snapshot '${NAME}'...\nINFO | Successfully loaded snapshot '${NAME}' using 435 ms\n`;
  const READY =
    "package:/data/app/~~x==/md.obsidian-y==/base.apk\r\n/data/local/tmp/chrome-command-line\r\n";

  it("accepts a loaded snapshot with Obsidian and the Chrome command line", () => {
    expect(readyProblems(NAME, LOADED, READY)).toEqual([]);
  });

  it("names each part that is not ready", () => {
    expect(
      readyProblems(NAME, "INFO | Cold boot: snapshot load failed\n", ""),
    ).toEqual([
      `the emulator did not load ${NAME}`,
      "md.obsidian is not installed",
      "/data/local/tmp/chrome-command-line is missing",
    ]);
  });

  it("refuses the disk of an earlier run, which holds the used marker", () => {
    expect(
      readyProblems(NAME, LOADED, `${READY}/data/local/tmp/zotlit-used\r\n`),
    ).toEqual(["/data/local/tmp/zotlit-used shows the disk of an earlier run"]);
  });
});

describe("avdProcesses", () => {
  it("finds the qemu processes of the AVD only", () => {
    const ps = [
      "  PID COMMAND",
      "  101 /sdk/emulator/qemu/darwin-aarch64/qemu-system-aarch64 -avd ZotLitE2E36 -no-window -port 5570",
      "  102 /sdk/emulator/qemu/darwin-aarch64/qemu-system-aarch64 -avd ZotLitWV133 -no-window",
      "  103 rg qemu-system -avd ZotLitE2E36",
      "  104 /sdk/emulator/qemu/darwin-aarch64/qemu-system-aarch64 -avd ZotLitE2E36x",
    ].join("\n");
    expect(avdProcesses(ps)).toEqual([101]);
  });
});

describe("recordEmulator", () => {
  it("writes the record of a qemu pid for the Memory Guard, and removes it", () => {
    const dir = mkdtempSync(join(tmpdir(), "emulator-record-"));
    onTestFinished(() => {
      rmSync(dir, { recursive: true, force: true });
    });
    const record = {
      holder: 1234,
      avd: "ZotLitE2E36",
      startedMs: 1_765_000_000_000,
    };
    recordEmulator(4321, record, dir);
    expect(readdirSync(join(dir, "memory-emulators"))).toEqual(["4321.json"]);
    expect(
      JSON.parse(readFileSync(join(dir, "memory-emulators/4321.json"), "utf8")),
    ).toEqual(record);
    removeEmulator(4321, dir);
    expect(readdirSync(join(dir, "memory-emulators"))).toEqual([]);
  });
});
