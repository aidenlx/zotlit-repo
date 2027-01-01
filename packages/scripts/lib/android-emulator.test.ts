import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { DESKTOP_DIR_ENV, emulatorRecords } from "@zotlit/config/memory-host";

import type { ReadyInputs } from "./android-emulator.ts";
import {
  AVD,
  avdProcesses,
  EMULATOR_FLAGS,
  IMAGE,
  obsidianApk,
  OFFLINE_PACKAGES,
  READY_RECIPE,
  readyAvd,
  readyProblems,
  readySnapshotName,
  sdkProperty,
} from "./android-emulator.ts";

const INPUTS: ReadyInputs = {
  recipe: READY_RECIPE,
  apkSha256: "a".repeat(64),
  emulatorRevision: "37.3.10",
  image: IMAGE,
  imageRevision: "8",
  flags: EMULATOR_FLAGS,
};

describe("readySnapshotName", () => {
  it("names the snapshot by a 12-character key", () => {
    expect(readySnapshotName(INPUTS)).toMatch(/^zotlit-ready-[0-9a-f]{12}$/);
    expect(readySnapshotName({ ...INPUTS })).toBe(readySnapshotName(INPUTS));
  });

  it.each([
    { apkSha256: "b".repeat(64) },
    { image: "system-images;android-36;google_apis;arm64-v8a" },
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
  it("finds the qemu processes of the AVDs of the Emulator Slot only", () => {
    const ps = [
      "  PID COMMAND",
      "  101 /sdk/emulator/qemu/darwin-aarch64/qemu-system-aarch64 -avd ZotLitE2E36 -no-window -port 5570",
      "  102 /sdk/emulator/qemu/darwin-aarch64/qemu-system-aarch64 -avd ZotLitWV133 -no-window",
      "  103 rg qemu-system -avd ZotLitE2E36",
      "  104 /sdk/emulator/qemu/darwin-aarch64/qemu-system-aarch64 -avd ZotLitE2E36x",
      "  105 /sdk/emulator/qemu/darwin-aarch64/qemu-system-aarch64 -avd ZotLitE2E36-0123456789ab -no-window",
      "  106 /sdk/emulator/qemu/darwin-aarch64/qemu-system-aarch64 -avd ZotLitE2E36-mine -no-window",
    ].join("\n");
    expect(avdProcesses(ps)).toEqual([101, 105]);
  });

  it("finds a qemu that names the AVD with @", () => {
    expect(
      avdProcesses("  111 qemu-system-aarch64 @ZotLitE2E36 -port 5580"),
    ).toEqual([111]);
  });
});

/** Its ps lists no emulator, so that a real emulator of the Mac does not hold the test. Its emulator deletes the snapshots of its AVD at a wipe, as the real one does. */
function fakeSdk(root: string) {
  const sdk = join(root, "sdk");
  const files: Record<string, string> = {
    "emulator/source.properties": "Pkg.Revision=1\n",
    [`${IMAGE.replaceAll(";", "/")}/source.properties`]: "Pkg.Revision=1\n",
    "emulator/emulator": `#!/bin/sh
if [ "$1" = -list-avds ]; then
  for dir in "$ANDROID_AVD_HOME"/*.avd; do basename "$dir" .avd; done
  exit 0
fi
echo $$ > "${root}/emulator.pid"
while [ $# -gt 0 ]; do
  case "$1" in
    -avd) snapshots="$ANDROID_AVD_HOME/$2.avd/snapshots"; echo "$snapshots" > "${root}/snapshots" ;;
    -wipe-data) rm -rf "$snapshots" ;;
    -snapshot) echo "INFO | Successfully loaded snapshot '$2' using 1 ms" ;;
  esac
  shift
done
touch "${root}/booted"
trap 'exit 0' TERM
while [ -d "${root}" ] && kill -0 ${process.pid} 2>/dev/null; do sleep 0.1; done
`,
    "cmdline-tools/latest/bin/avdmanager": `#!/bin/sh
cat > /dev/null
mkdir -p "$ANDROID_AVD_HOME/$4.avd"
touch "$ANDROID_AVD_HOME/$4.ini"
`,
    "bin/ps": "#!/bin/sh\necho '  PID COMMAND'\n",
    "platform-tools/adb": `#!/bin/sh
shift 2
echo "$*" >> "${root}/adb.log"
case "$1 $2" in
  "shell am") [ "$3" != get-started-user-state ] || echo RUNNING_UNLOCKED ;;
  "shell cat") echo @webview_devtools_remote_1 ;;
  "emu avd") mkdir -p "$(cat "${root}/snapshots")/$5"; echo OK ;;
  "shell getprop") [ ! -f "${root}/booted" ] || echo 1 ;;
  "shell pm"*) printf 'package:/data/app/md.obsidian/base.apk\\n/data/local/tmp/chrome-command-line\\n' ;;
  "emu kill") rm "${root}/booted"; kill "$(cat "${root}/emulator.pid")" ;;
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
  const avdHome = join(root, "avd");
  mkdirSync(avdHome);
  return { sdk, avdHome };
}

const readyOf = (apkSha256: string) =>
  readySnapshotName({
    recipe: READY_RECIPE,
    apkSha256,
    emulatorRevision: "1",
    image: IMAGE,
    imageRevision: "1",
    flags: EMULATOR_FLAGS,
  });

describe("startEmulator", () => {
  async function start({
    touchFails = false,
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
    const { sdk, avdHome } = fakeSdk(root);
    const snapshotOf = (sha256: string) => {
      const name = readyOf(sha256);
      return join(avdHome, `${readyAvd(name)}.avd`, "snapshots", name);
    };
    if (!snapshotMissing) mkdirSync(snapshotOf(apkSha256), { recursive: true });
    const state = join(root, "state");
    mkdirSync(state);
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
    const startWith = (sha256: string) =>
      startEmulator({
        apk: { path: join(root, "obsidian.apk"), sha256 },
        logFile,
        signal: new AbortController().signal,
      });
    return {
      state,
      avdHome,
      apkSha256,
      snapshotOf,
      startWith,
      emulatorPid: () =>
        Number(readFileSync(join(root, "emulator.pid"), "utf8")),
      adbCalls: () =>
        readFileSync(join(root, "adb.log"), "utf8").trim().split("\n"),
      started: startWith(apkSha256),
    };
  }

  it("records the emulator for the Memory Guard at the start and removes the record at the stop", async () => {
    const { state, started, apkSha256 } = await start();
    const emulator = await started;
    expect(emulatorRecords(state).get(emulator.pid)).toMatchObject({
      holder: process.pid,
      avd: readyAvd(readyOf(apkSha256)),
    });
    await emulator.stop();
    expect(emulatorRecords(state).size).toBe(0);
  });

  it("keeps the Ready Snapshot of another worktree when it makes its own", async () => {
    const { started, startWith, snapshotOf, apkSha256 } = await start();
    await (await started).stop();
    const other = "d".repeat(64);
    await (await startWith(other)).stop();
    expect(existsSync(snapshotOf(other))).toBe(true);
    expect(existsSync(snapshotOf(apkSha256))).toBe(true);
  });

  it("removes an AVD of the Emulator Slot that no run used for 14 days when it makes a new AVD", async () => {
    const { started, startWith, avdHome } = await start();
    await (await started).stop();
    const now = Temporal.Instant.from("2026-12-21T00:00:00Z");
    using _clock = vi.spyOn(Temporal.Now, "instant").mockReturnValue(now);
    const days = (count: number) =>
      now.epochMilliseconds / 1000 - count * 24 * 60 * 60;
    for (const [name, age] of [
      [AVD, 15],
      [`${AVD}-0123456789ab`, 13],
      [`${AVD}-mine`, 15],
      ["ZotLitAndroid", 15],
    ] as const) {
      mkdirSync(join(avdHome, `${name}.avd`));
      writeFileSync(join(avdHome, `${name}.ini`), "");
      utimesSync(join(avdHome, `${name}.avd`), days(age), days(age));
    }
    await (await startWith("d".repeat(64))).stop();
    const names = readdirSync(avdHome);
    expect(names).not.toContain(`${AVD}.avd`);
    expect(names).not.toContain(`${AVD}.ini`);
    expect(names).toContain(`${AVD}-0123456789ab.avd`);
    expect(names).toContain(`${AVD}-mine.avd`);
    expect(names).toContain("ZotLitAndroid.avd");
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

describe("obsidianApk", () => {
  const APK = "the pinned APK";
  const PIN = {
    version: "0.0.0-test",
    sha256: createHash("sha256").update(APK).digest("hex"),
  };
  const APK_URL =
    "https://github.com/obsidianmd/obsidian-releases/releases/download/v0.0.0-test/Obsidian-0.0.0-test.apk";

  type Answer = "apk" | "broken" | "missing";

  async function github(answers: Answer[]) {
    const cache = mkdtempSync(join(tmpdir(), "zt-obsidian-apk-"));
    onTestFinished(() => rmSync(cache, { recursive: true, force: true }));
    const server = createServer((_request, response) => {
      const answer = answers.shift() ?? "missing";
      if (answer === "missing") response.writeHead(404).end();
      else if (answer === "apk") response.end(APK);
      else {
        response.writeHead(200, { "content-length": APK.length });
        response.write(APK.slice(0, 5), () => response.destroy());
      }
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    onTestFinished(() => void server.close());
    const { port } = server.address() as AddressInfo;
    const requests: string[] = [];
    const send = fetch;
    vi.stubGlobal("fetch", (url: string) => {
      requests.push(url);
      return send(`http://127.0.0.1:${port}/`);
    });
    onTestFinished(() => void vi.unstubAllGlobals());
    const files = () =>
      readdirSync(cache, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => entry.name);
    return { cache, requests, files };
  }

  it("downloads the APK again after one broken download, then keeps it", async () => {
    const { cache, requests, files } = await github(["broken", "apk"]);

    const apk = await obsidianApk(PIN, cache);
    expect(readFileSync(apk.path, "utf8")).toBe(APK);
    expect(await obsidianApk(PIN, cache)).toEqual(apk);

    expect(requests).toEqual([APK_URL, APK_URL]);
    expect(files()).toEqual(["Obsidian-0.0.0-test.apk"]);
  });

  it("downloads the APK again when the cached file has another SHA-256", async () => {
    const { cache, requests } = await github(["apk", "apk"]);
    const { path } = await obsidianApk(PIN, cache);
    writeFileSync(path, APK.slice(0, 5));

    await obsidianApk(PIN, cache);

    expect(readFileSync(path, "utf8")).toBe(APK);
    expect(requests).toHaveLength(2);
  });

  it.each<[Answer, string]>([
    ["broken", "terminated: other side closed"],
    ["missing", "HTTP 404 Not Found"],
  ])(
    "names the URL and the cause when both downloads are %s, and keeps no file",
    async (answer, cause) => {
      const { cache, requests, files } = await github([answer, answer, "apk"]);

      await expect(obsidianApk(PIN, cache)).rejects.toThrow(
        `Cannot download ${APK_URL}: ${cause}. Run the command again to download it again.`,
      );

      expect(requests).toHaveLength(2);
      expect(files()).toEqual([]);
      const { path } = await obsidianApk(PIN, cache);
      expect(readFileSync(path, "utf8")).toBe(APK);
    },
  );
});
