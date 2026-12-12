import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import { constants, homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

import { desktopStateDir } from "@zotlit/config/memory-gate";

const execFileAsync = promisify(execFile);

/** The one AVD of the Android journeys. The Mac runs one emulator of it at a time, on one port. */
export const AVD = "ZotLitE2E36";
export const EMULATOR_PORT = 5570;
export const SERIAL = `emulator-${EMULATOR_PORT}`;
export const OBSIDIAN_PACKAGE = "md.obsidian";
/** 2560 MB is the RAM floor of the android-36 image: with less, the emulator still gives the guest 2560 MB. */
export const EMULATOR_FLAGS = [
  "-no-window",
  "-no-audio",
  "-no-metrics",
  "-memory",
  "2560",
  "-gpu",
  "swiftshader_indirect",
] as const;

const IMAGE = `system-images;android-36;google_apis;${process.arch === "arm64" ? "arm64-v8a" : "x86_64"}`;
const CHROME_COMMAND_LINE = "/data/local/tmp/chrome-command-line";
/** Written after each start. A boot that did not load the snapshot keeps the disk of the run before, and with it this file. */
const USED_MARKER = "/data/local/tmp/zotlit-used";
const READY_PREFIX = "zotlit-ready-";
const HELD = "another Mobile run holds the emulator";
const SIGNALS = ["SIGTERM", "SIGINT", "SIGHUP"] as const;
const EMULATOR_RECORDS = "memory-emulators";

export const androidHome =
  process.env.ANDROID_HOME ?? "/opt/homebrew/share/android-commandlinetools";

export const androidEnv = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => name !== "ZOTLIT_E2E_CLOUD_PASSWORD",
    ),
  ),
  ANDROID_HOME: androidHome,
  JAVA_HOME:
    process.env.JAVA_HOME ??
    "/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home",
};

const avdDir = join(
  process.env.ANDROID_AVD_HOME ?? join(homedir(), ".android/avd"),
  `${AVD}.avd`,
);
const snapshotsDir = join(avdDir, "snapshots");

export async function adb(
  args: readonly string[],
  timeoutMs = 20_000,
): Promise<string> {
  const { stdout } = await execFileAsync(
    `${androidHome}/platform-tools/adb`,
    ["-s", SERIAL, ...args],
    { timeout: timeoutMs, env: androidEnv, maxBuffer: 1 << 24 },
  );
  return stdout;
}

/** The value of `key` in a source.properties or config.ini file of the Android SDK. */
export function sdkProperty(text: string, key: string): string {
  const line = text
    .split("\n")
    .find((candidate) => candidate.split("=")[0]?.trim() === key);
  if (line === undefined) throw new Error(`The file has no ${key}`);
  return line.slice(line.indexOf("=") + 1).trim();
}

export interface ReadyInputs {
  apkSha256: string;
  emulatorRevision: string;
  imageRevision: string;
  flags: readonly string[];
}

/** The name of the Ready Snapshot. A new APK, emulator, system image or flag set gives a new name, so a run makes the snapshot again. */
export function readySnapshotName({
  apkSha256,
  emulatorRevision,
  imageRevision,
  flags,
}: ReadyInputs): string {
  const key = createHash("sha256")
    .update(JSON.stringify([apkSha256, emulatorRevision, imageRevision, flags]))
    .digest("hex");
  return `${READY_PREFIX}${key.slice(0, 12)}`;
}

/** The shell command whose output readyProblems reads. */
const READY_CHECK = `pm path ${OBSIDIAN_PACKAGE}; for file in ${CHROME_COMMAND_LINE} ${USED_MARKER}; do [ -f $file ] && echo $file; done; true`;

/** Why a boot from the Ready Snapshot `name` is not in the Ready state, from the emulator output and the output of READY_CHECK. */
export function readyProblems(
  name: string,
  emulatorOutput: string,
  checkOutput: string,
): string[] {
  const lines = new Set(checkOutput.split("\n").map((line) => line.trim()));
  return [
    emulatorOutput.includes(`Successfully loaded snapshot '${name}'`)
      ? []
      : [`the emulator did not load ${name}`],
    [...lines].some((line) => line.startsWith("package:"))
      ? []
      : [`${OBSIDIAN_PACKAGE} is not installed`],
    lines.has(CHROME_COMMAND_LINE) ? [] : [`${CHROME_COMMAND_LINE} is missing`],
    lines.has(USED_MARKER)
      ? [`${USED_MARKER} shows the disk of an earlier run`]
      : [],
  ].flat();
}

/** The pids of the qemu-system processes of AVD in the output of "ps -axo pid,command". */
export function avdProcesses(ps: string): number[] {
  return ps.split("\n").flatMap((line) => {
    const [pid = "", program = "", ...args] = line.trim().split(/\s+/);
    const avd = args.indexOf("-avd");
    return program.split("/").at(-1)?.startsWith("qemu-system") &&
      avd !== -1 &&
      args[avd + 1] === AVD
      ? [Number(pid)]
      : [];
  });
}

/** An emulator of an earlier run can still be stopping. It is not the process of this run, so this run waits and does not end it. */
async function waitUntilNoEmulator() {
  for (let second = 0; ; second++) {
    const held = (await adb(["devices"]).catch(() => "")).includes(SERIAL);
    const { stdout } = await execFileAsync("ps", ["-axo", "pid,command"], {
      maxBuffer: 1 << 24,
    });
    const pids = avdProcesses(stdout);
    if (!held && pids.length === 0) return;
    if (second >= 30)
      throw new Error(
        `${HELD}: after 30 s, ${[
          ...(held ? [`${SERIAL} is still in "adb devices"`] : []),
          ...pids.map((pid) => `qemu pid ${pid} of ${AVD} still runs`),
        ].join(" and ")}. Start this run again when that emulator has stopped.`,
      );
    await delay(1000);
  }
}

/** Tells the Memory Guard that the live process `holder` owns a qemu process of a ZotLit AVD, so the guard does not end it as a stray emulator. */
export interface EmulatorRecord {
  holder: number;
  avd: string;
  startedMs: number;
}

export function recordEmulator(
  pid: number,
  record: EmulatorRecord,
  dir: string = desktopStateDir(),
): void {
  const folder = join(dir, EMULATOR_RECORDS);
  mkdirSync(folder, { recursive: true });
  const path = join(folder, `${pid}.json`);
  writeFileSync(`${path}.tmp`, JSON.stringify(record));
  renameSync(`${path}.tmp`, path);
}

export function removeEmulator(
  pid: number,
  dir: string = desktopStateDir(),
): void {
  rmSync(join(dir, EMULATOR_RECORDS, `${pid}.json`), { force: true });
}

export interface Emulator extends AsyncDisposable {
  readonly pid: number;
  /** Stops the emulator so that its snapshots stay valid: a SIGKILL makes the emulator delete the snapshot at the next boot. */
  stop(): Promise<void>;
}

/** The emulator ended before boot_completed. A damaged snapshot ends it this way at each load, about 2 s after the start. */
class EmulatorExitError extends Error {
  readonly exit: string;
  constructor(exit: string, logFile: string) {
    super(
      `The emulator stopped with ${exit} before its boot ended; see ${logFile}`,
    );
    this.exit = exit;
  }
}

interface Booted extends Emulator {
  output(): string;
}

async function ensureAvd() {
  const { stdout } = await execFileAsync(
    `${androidHome}/emulator/emulator`,
    ["-list-avds"],
    { env: androidEnv },
  );
  if (stdout.split("\n").includes(AVD)) return;
  const create = spawn(
    `${androidHome}/cmdline-tools/latest/bin/avdmanager`,
    ["create", "avd", "-n", AVD, "-k", IMAGE],
    { env: androidEnv, stdio: ["pipe", "ignore", "inherit"] },
  );
  create.stdin.end("no\n");
  const code = await new Promise((done) => create.on("close", done));
  if (code !== 0)
    throw new Error(
      `avdmanager could not create ${AVD}. Install the image first: sdkmanager '${IMAGE}'`,
    );
}

async function revision(dir: string) {
  return sdkProperty(
    await readFile(join(dir, "source.properties"), "utf8"),
    "Pkg.Revision",
  );
}

async function currentReadyName(apkSha256: string) {
  const sysdir = sdkProperty(
    await readFile(join(avdDir, "config.ini"), "utf8"),
    "image.sysdir.1",
  );
  return readySnapshotName({
    apkSha256,
    emulatorRevision: await revision(join(androidHome, "emulator")),
    imageRevision: await revision(join(androidHome, sysdir)),
    flags: EMULATOR_FLAGS,
  });
}

/**
 * Spawns the emulator as a child of this process, not detached, so that it
 * stays a descendant of the admitted run. Until the stop, a SIGTERM, SIGINT
 * or SIGHUP to this process sends SIGTERM to the emulator first.
 */
interface Run {
  logFile: string;
  /** The process that spawns the emulator. The Memory Guard spares an emulator whose holder is alive. */
  holder: number;
}

async function boot(flags: readonly string[], run: Run): Promise<Booted> {
  const { logFile } = run;
  await waitUntilNoEmulator();
  await using stack = new AsyncDisposableStack();
  const log = stack.adopt(
    createWriteStream(logFile, { flags: "a" }),
    (stream) => {
      stream.end();
    },
  );
  const child = spawn(
    `${androidHome}/emulator/emulator`,
    ["-avd", AVD, ...EMULATOR_FLAGS, "-port", String(EMULATOR_PORT), ...flags],
    { env: androidEnv, stdio: ["ignore", "pipe", "pipe"] },
  );
  const { pid } = child;
  if (pid === undefined)
    throw new Error(`The emulator did not start; see ${logFile}`);
  recordEmulator(pid, {
    holder: run.holder,
    avd: AVD,
    startedMs: Temporal.Now.instant().epochMilliseconds,
  });
  let output = "";
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      log.write(chunk);
    });
  const exited = new Promise<void>((done) =>
    child.once("exit", () => {
      removeEmulator(pid);
      done();
    }),
  );
  const within = (ms: number) =>
    Promise.race([exited.then(() => true), delay(ms, false, { ref: false })]);
  const onSignal = (signal: NodeJS.Signals) => {
    child.kill("SIGTERM");
    removeEmulator(pid);
    release();
    process.kill(process.pid, signal);
    setTimeout(() => process.exit(128 + constants.signals[signal]), 2000);
  };
  const release = () => {
    for (const signal of SIGNALS) process.off(signal, onSignal);
  };
  for (const signal of SIGNALS) process.on(signal, onSignal);
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      await adb(["emu", "kill"]).catch(() => undefined);
      if (!(await within(30_000))) {
        child.kill("SIGTERM");
        if (!(await within(10_000))) {
          child.kill("SIGKILL");
          await exited;
        }
      }
    }
    release();
  };
  stack.defer(stop);
  const until = performance.now() + 240_000;
  for (;;) {
    if (child.exitCode !== null || child.signalCode !== null)
      throw output.includes("Running multiple emulators with the same AVD")
        ? new Error(HELD)
        : new EmulatorExitError(
            child.signalCode ?? `code ${child.exitCode}`,
            logFile,
          );
    const completed = await adb(
      ["shell", "getprop", "sys.boot_completed"],
      5_000,
    )
      .then((value) => value.trim() === "1")
      .catch(() => false);
    if (completed) break;
    if (performance.now() > until)
      throw new Error(
        `The emulator did not finish its boot in 240 s; see ${logFile}`,
      );
    await delay(250);
  }
  const owned = stack.move();
  const dispose = () => owned.disposeAsync();
  return {
    pid,
    output: () => output,
    stop: dispose,
    [Symbol.asyncDispose]: dispose,
  };
}

/** The first boot after a wipe sets boot_completed before user 0 is unlocked. A snapshot saved then finishes that boot after each load, and Obsidian starts about 20 s later. */
async function untilDevice(
  args: readonly string[],
  ready: (output: string) => boolean,
) {
  const until = performance.now() + 120_000;
  for (;;) {
    const output = await adb(args).catch((error: unknown) => String(error));
    if (ready(output)) return;
    if (performance.now() > until)
      throw new Error(
        `adb ${args.join(" ")} still prints "${output.trim()}" after 120 s`,
      );
    await delay(500);
  }
}

async function makeReadySnapshot(name: string, apk: string, run: Run) {
  await using stack = new AsyncDisposableStack();
  const emulator = stack.use(
    await boot(["-no-snapshot-load", "-no-snapshot-save", "-wipe-data"], run),
  );
  await untilDevice(["shell", "am", "get-started-user-state", "0"], (state) =>
    state.includes("RUNNING_UNLOCKED"),
  );
  await adb(["install", "-r", apk], 120_000);
  await adb([
    "shell",
    `echo 'chrome --disable-fre --no-default-browser-check --no-first-run' > ${CHROME_COMMAND_LINE}`,
  ]);
  await adb([
    "shell",
    "am",
    "set-debug-app",
    "--persistent",
    "com.android.chrome",
  ]);
  await adb(
    ["shell", "am", "start", "-W", "-n", `${OBSIDIAN_PACKAGE}/.MainActivity`],
    120_000,
  );
  await untilDevice(["shell", "cat", "/proc/net/unix"], (sockets) =>
    sockets.includes("webview_devtools_remote_"),
  );
  await adb(["shell", "am", "force-stop", OBSIDIAN_PACKAGE]);
  await adb(["shell", "am", "wait-for-broadcast-idle"], 120_000);
  const saved = (
    await adb(["emu", "avd", "snapshot", "save", name], 120_000)
  ).trim();
  if (saved !== "OK")
    throw new Error(`The emulator could not save ${name}: ${saved}`);
  await adb(["shell", "touch", USED_MARKER]);
  stack.move();
  return emulator;
}

/**
 * Starts the emulator in the Ready state: Obsidian installed and Chrome set up
 * to open a Custom Tab with no first-run pages. It boots from the Ready
 * Snapshot in about 3 s. When the snapshot is missing or not in the Ready
 * state, it boots with wiped data, makes the Ready state and saves it as the
 * snapshot. The wipe deletes each other snapshot of the AVD.
 */
export async function startEmulator({
  apk,
  logFile,
}: {
  apk: { path: string; sha256: string };
  logFile: string;
}): Promise<Emulator> {
  const run = { logFile, holder: process.pid };
  await ensureAvd();
  const name = await currentReadyName(apk.sha256);
  const started = performance.now();
  const seconds = () => ((performance.now() - started) / 1000).toFixed(1);
  let reason = "it does not exist";
  let loaded: Booted | undefined;
  if (existsSync(join(snapshotsDir, name))) {
    loaded = await boot(["-snapshot", name, "-no-snapshot-save"], run).catch(
      (error: unknown) => {
        if (!(error instanceof EmulatorExitError)) throw error;
        rmSync(join(snapshotsDir, name), { recursive: true, force: true });
        reason = `the emulator stopped while it loaded the snapshot (${error.exit})`;
        return undefined;
      },
    );
  }
  if (loaded) {
    const problems = readyProblems(
      name,
      loaded.output(),
      await adb(["shell", READY_CHECK]).catch((error: unknown) =>
        String(error),
      ),
    );
    if (problems.length === 0) {
      await adb(["shell", "touch", USED_MARKER]);
      console.log(`Android emulator: booted from ${name} in ${seconds()} s`);
      return loaded;
    }
    reason = problems.join(", ");
    await loaded.stop();
  }
  const made = await makeReadySnapshot(name, apk.path, run);
  console.log(
    `Android emulator: made ${name} in ${seconds()} s, because ${reason}`,
  );
  return made;
}
