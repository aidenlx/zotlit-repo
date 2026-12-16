import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import {
  DESKTOP_DIR_ENV,
  emulatorRecords,
  MEMORY_EMULATORS,
} from "@zotlit/config/memory-host";

import type { ReadyInputs } from "./android-emulator.ts";
import {
  AVD,
  avdProcesses,
  EMULATOR_FLAGS,
  OFFLINE_PACKAGES,
  READY_RECIPE,
  readyProblems,
  readySnapshotName,
  sdkProperty,
} from "./android-emulator.ts";

const INPUTS: ReadyInputs = {
  recipe: READY_RECIPE,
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
    { recipe: READY_RECIPE + 1 },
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

  it("finds a qemu that names the AVD with @", () => {
    expect(
      avdProcesses("  111 qemu-system-aarch64 @ZotLitE2E36 -port 5580"),
    ).toEqual([111]);
  });
});

/** Its ps lists no emulator, so that a real emulator of the Mac does not hold the test. */
function fakeSdk(root: string, snapshot: string) {
  const sdk = join(root, "sdk");
  const files: Record<string, string> = {
    "emulator/source.properties": "Pkg.Revision=1\n",
    "system-images/test/source.properties": "Pkg.Revision=1\n",
    "emulator/emulator": `#!/bin/sh
[ "$1" = -list-avds ] && { echo ${AVD}; exit 0; }
echo $$ > "${root}/emulator.pid"
echo "INFO | Successfully loaded snapshot '${snapshot}' using 1 ms"
trap 'exit 0' TERM
while :; do sleep 0.1; done
`,
    "bin/ps": "#!/bin/sh\necho '  PID COMMAND'\n",
    "platform-tools/adb": `#!/bin/sh
shift 2
echo "$*" >> "${root}/adb.log"
case "$1 $2" in
  "shell am") [ "$3" != get-started-user-state ] || echo RUNNING_UNLOCKED ;;
  "shell cat") echo @webview_devtools_remote_1 ;;
  "emu avd") echo OK ;;
  "shell getprop") echo 1 ;;
  "shell pm"*) printf 'package:/data/app/md.obsidian/base.apk\\n/data/local/tmp/chrome-command-line\\n' ;;
  "emu kill") kill "$(cat "${root}/emulator.pid")" ;;
  "shell touch") [ -z "$FAKE_TOUCH_FAILS" ] || exit 1 ;;
esac
exit 0
`,
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(sdk, path, ".."), { recursive: true });
    writeFileSync(join(sdk, path), text);
    chmodSync(join(sdk, path), 0o755);
  }
  const avd = join(root, "avd", `${AVD}.avd`);
  mkdirSync(join(avd, "snapshots", snapshot), { recursive: true });
  writeFileSync(
    join(avd, "config.ini"),
    "image.sysdir.1=system-images/test/\n",
  );
  return { sdk, avdHome: join(root, "avd") };
}

describe("startEmulator", () => {
  async function start({
    touchFails = false,
    recordsBlocked = false,
    logIsDir = false,
    snapshotMissing = false,
  } = {}) {
    const root = mkdtempSync(join(tmpdir(), "android-emulator-"));
    onTestFinished(() => {
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
      rmSync(root, { recursive: true, force: true });
    });
    const apkSha256 = "c".repeat(64);
    const { sdk, avdHome } = fakeSdk(
      root,
      readySnapshotName({
        recipe: READY_RECIPE,
        apkSha256,
        emulatorRevision: "1",
        imageRevision: "1",
        flags: EMULATOR_FLAGS,
      }),
    );
    if (snapshotMissing)
      rmSync(join(avdHome, `${AVD}.avd`, "snapshots"), { recursive: true });
    const state = join(root, "state");
    mkdirSync(state);
    if (recordsBlocked)
      mkdirSync(join(state, MEMORY_EMULATORS), { mode: 0o555 });
    const logFile = join(root, "emulator.log");
    if (logIsDir) mkdirSync(logFile);
    vi.stubEnv("ANDROID_HOME", sdk);
    vi.stubEnv("PATH", `${join(sdk, "bin")}:${process.env.PATH}`);
    vi.stubEnv("ANDROID_AVD_HOME", avdHome);
    vi.stubEnv(DESKTOP_DIR_ENV, state);
    vi.stubEnv("FAKE_TOUCH_FAILS", touchFails ? "1" : "");
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.resetModules();
    const { startEmulator } = await import("./android-emulator.ts");
    return {
      state,
      emulatorPid: () =>
        Number(readFileSync(join(root, "emulator.pid"), "utf8")),
      adbCalls: () =>
        readFileSync(join(root, "adb.log"), "utf8").trim().split("\n"),
      started: startEmulator({
        apk: { path: join(root, "obsidian.apk"), sha256: apkSha256 },
        logFile,
        signal: new AbortController().signal,
      }),
    };
  }

  it("records the emulator for the Memory Guard at the start and removes the record at the stop", async () => {
    const { state, started } = await start();
    const emulator = await started;
    expect(emulatorRecords(state).get(emulator.pid)).toMatchObject({
      holder: process.pid,
      avd: AVD,
    });
    await emulator.stop();
    expect(emulatorRecords(state).size).toBe(0);
  });

  it("saves the Ready Snapshot after it blocks the network of each self-updating app", async () => {
    const { started, adbCalls } = await start({ snapshotMissing: true });
    const emulator = await started;
    await emulator.stop();
    const calls = adbCalls();
    const saved = calls.findIndex((call) =>
      call.startsWith("emu avd snapshot save"),
    );
    expect(saved).toBeGreaterThan(0);
    expect(calls.slice(0, saved)).toEqual(
      expect.arrayContaining([
        "shell cmd connectivity set-chain3-enabled true",
        ...OFFLINE_PACKAGES.map(
          (name) =>
            `shell cmd connectivity set-package-networking-enabled false ${name}`,
        ),
      ]),
    );
  });

  it.each([
    {
      failure: "the write of the used marker fails",
      touchFails: true,
      error: "Command failed",
    },
    {
      failure: "the record for the Memory Guard cannot be written",
      recordsBlocked: true,
      error: "EACCES",
    },
    { failure: "the log is a directory", logIsDir: true, error: "EISDIR" },
  ])(
    "stops the emulator and removes its record when $failure",
    { timeout: 30_000 },
    async ({ error, ...failure }) => {
      const { state, started, emulatorPid } = await start(failure);
      await expect(started).rejects.toThrow(error);
      expect(alive(emulatorPid())).toBe(false);
      expect(emulatorRecords(state).size).toBe(0);
    },
  );
});

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
