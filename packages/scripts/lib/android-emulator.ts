import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream, existsSync, openSync, rmSync } from "node:fs";
import {
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

import { zotlitAvd } from "@zotlit/config/memory-guard";
import {
  desktopStateDir,
  emulatorRecords,
  isAlive,
  readProcessTable,
  recordEmulator,
  removeEmulator,
} from "@zotlit/config/memory-host";
import { regex } from "@zotlit/config/regex";

const execFileAsync = promisify(execFile);

/** Each Ready Snapshot has its own AVD, `ZotLitE2E36-<key>`. The wipe before a new snapshot deletes every snapshot of its AVD, and another worktree can still use one. The 36 stays, so that worktrees on any image find each other's emulators and unused AVDs. */
export const AVD = "ZotLitE2E36";
export const EMULATOR_PORT = 5570;
export const SERIAL = `emulator-${EMULATOR_PORT}`;
export const OBSIDIAN_PACKAGE = "md.obsidian";
/** 2560 MB was the RAM floor of the android-36 image: with less, the emulator still gave the guest 2560 MB. The floor of android-37.2 is not measured; the emulator log says "Increasing RAM size to" when it is higher. */
export const EMULATOR_FLAGS = [
  "-no-window",
  "-no-audio",
  "-no-metrics",
  "-memory",
  "2560",
  "-gpu",
  "swiftshader_indirect",
] as const;

export const IMAGE = `system-images;android-37.2;google_apis;${process.arch === "arm64" ? "arm64-v8a" : "x86_64"}`;
const CHROME_COMMAND_LINE = "/data/local/tmp/chrome-command-line";
const CHROME_FLAGS = [
  "--disable-fre",
  "--no-default-browser-check",
  "--no-first-run",
  "--disable-component-update",
  // IPH_CCTMinimized is a help bubble on the first Custom Tab. It takes the first Back.
  "--disable-features=IPH_CCTMinimized,OptimizationHints,OptimizationGuideModelDownloading",
];
/** Google apps of the system image that download their updates in the first seconds after each boot. A run discards its disk, so without a block each run downloads them again: 25 to 80 MB in the first minute. */
export const OFFLINE_PACKAGES = [
  "com.google.android.apps.messaging",
  "com.google.android.configupdater",
  "com.google.android.googlequicksearchbox",
  "com.google.android.inputmethod.latin",
] as const;
/** Written after each start. A boot that did not load the snapshot keeps the disk of the run before, and with it this file. */
const USED_MARKER = "/data/local/tmp/zotlit-used";
const READY_PREFIX = "zotlit-ready-";
const HELD = "another Mobile run holds the emulator";
/** Part of the snapshot name. Increase it when makeReadySnapshot changes, so that each run makes the snapshot again. */
export const READY_RECIPE = 3;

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

const avdHome = process.env.ANDROID_AVD_HOME ?? join(homedir(), ".android/avd");
const AVD_UNUSED_MS = 14 * 24 * 60 * 60 * 1000;
const root = resolve(import.meta.dirname, "../../..");
const apkCache = join(root, ".scratch/android-e2e");
/** The device slot reads the pin as text, as packages/scripts cannot import @zotlit/e2e. */
const OBSIDIAN_PIN = join(root, "packages/e2e/src/obsidian-version.ts");

export interface ObsidianApk {
  version: string;
  sha256: string;
}

const PIN_VERSION = regex('OBSIDIAN_VERSION = "(?<version>[^"]+)"');
const PIN_SHA256 = regex('OBSIDIAN_APK_SHA256 =\\s*"(?<sha256>[0-9a-f]{64})"');

export async function pinnedObsidianApk(): Promise<ObsidianApk> {
  const text = await readFile(OBSIDIAN_PIN, "utf8");
  const version = PIN_VERSION.exec(text)?.groups.version;
  const sha256 = PIN_SHA256.exec(text)?.groups.sha256;
  if (!version || !sha256)
    throw new Error(
      `${OBSIDIAN_PIN} has no OBSIDIAN_VERSION or OBSIDIAN_APK_SHA256`,
    );
  return { version, sha256 };
}

export async function obsidianApk(
  { version, sha256 }: ObsidianApk,
  cache = apkCache,
) {
  const path = join(cache, `Obsidian-${version}.apk`);
  if (!existsSync(path)) {
    const answer = await fetch(
      `https://github.com/obsidianmd/obsidian-releases/releases/download/v${version}/Obsidian-${version}.apk`,
    );
    if (!answer.ok)
      throw new Error(`The APK download failed: ${answer.status}`);
    await mkdir(cache, { recursive: true });
    await writeFile(path, new Uint8Array(await answer.arrayBuffer()));
  }
  const digest = createHash("sha256")
    .update(await readFile(path))
    .digest("hex");
  if (digest !== sha256)
    throw new Error(`${path} has sha256 ${digest}, not ${sha256}`);
  return { path, sha256 };
}

export async function adb(
  args: readonly string[],
  timeoutMs = 20_000,
): Promise<string> {
  const { stdout } = await execFileAsync(
    `${androidHome}/platform-tools/adb`,
    ["-s", SERIAL, ...args],
    { timeout: timeoutMs, env: androidEnv, maxBuffer: 1 << 26 },
  );
  return stdout;
}

export function sdkProperty(text: string, key: string): string {
  const line = text
    .split("\n")
    .find((candidate) => candidate.split("=")[0]?.trim() === key);
  if (line === undefined) throw new Error(`The file has no ${key}`);
  return line.slice(line.indexOf("=") + 1).trim();
}

export interface ReadyInputs {
  recipe: number;
  apkSha256: string;
  emulatorRevision: string;
  image: string;
  imageRevision: string;
  flags: readonly string[];
}

export function readySnapshotName({
  recipe,
  apkSha256,
  emulatorRevision,
  image,
  imageRevision,
  flags,
}: ReadyInputs): string {
  const key = createHash("sha256")
    .update(
      JSON.stringify([
        recipe,
        apkSha256,
        emulatorRevision,
        image,
        imageRevision,
        flags,
      ]),
    )
    .digest("hex");
  return `${READY_PREFIX}${key.slice(0, 12)}`;
}

export function readyAvd(snapshot: string): string {
  return `${AVD}-${snapshot.slice(READY_PREFIX.length)}`;
}

/** The AVD without a key is the one of a worktree from before each snapshot had its own. */
const E2E_AVD = regex("^ZotLitE2E36(?:-[0-9a-f]{12})?$");

function isE2eAvd(name: string | undefined): boolean {
  return name !== undefined && E2E_AVD.test(name);
}

const READY_CHECK = `pm path ${OBSIDIAN_PACKAGE}; for file in ${CHROME_COMMAND_LINE} ${USED_MARKER}; do [ -f $file ] && echo $file; done; true`;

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

export function avdProcesses(ps: string): number[] {
  return ps.split("\n").flatMap((line) => {
    const [pid = "", ...command] = line.trim().split(/\s+/);
    return isE2eAvd(zotlitAvd(command.join(" "))) ? [Number(pid)] : [];
  });
}

/** An emulator of an earlier run can still be stopping. It is not the process of this run, so this run waits and does not end it. */
async function waitUntilNoEmulator(signal: AbortSignal) {
  for (let second = 0; ; second++) {
    signal.throwIfAborted();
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

export interface Emulator extends AsyncDisposable {
  readonly pid: number;
  stop(): Promise<void>;
}

/** A damaged snapshot ends the emulator this way at each load, about 2 s after the start. */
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

/** An AVD takes about 4 GB. Each start of its emulator writes in its folder, so the time of the folder is its last use. */
async function removeUnusedAvds() {
  const oldest = Temporal.Now.instant().epochMilliseconds - AVD_UNUSED_MS;
  for (const entry of await readdir(avdHome).catch(() => [])) {
    const name = entry.endsWith(".avd") ? entry.slice(0, -4) : undefined;
    if (name === undefined || !isE2eAvd(name)) continue;
    const dir = join(avdHome, entry);
    if ((await stat(dir)).mtimeMs > oldest) continue;
    await rm(dir, { recursive: true, force: true });
    await rm(join(avdHome, `${name}.ini`), { force: true });
    console.log(
      `Android emulator: removed the AVD ${name}, which no run used for 14 days`,
    );
  }
}

async function ensureAvd(avd: string) {
  const { stdout } = await execFileAsync(
    `${androidHome}/emulator/emulator`,
    ["-list-avds"],
    { env: androidEnv },
  );
  if (stdout.split("\n").includes(avd)) return;
  await removeUnusedAvds();
  const create = spawn(
    `${androidHome}/cmdline-tools/latest/bin/avdmanager`,
    ["create", "avd", "-n", avd, "-k", IMAGE],
    { env: androidEnv, stdio: ["pipe", "ignore", "inherit"] },
  );
  create.stdin.end("no\n");
  const code = await new Promise((done) => create.on("close", done));
  if (code !== 0)
    throw new Error(
      `avdmanager could not create ${avd}. Install the image first: sdkmanager '${IMAGE}'`,
    );
}

async function revision(dir: string) {
  return sdkProperty(
    await readFile(join(dir, "source.properties"), "utf8"),
    "Pkg.Revision",
  );
}

async function currentReadyName(apkSha256: string) {
  const imageDir = join(androidHome, ...IMAGE.split(";"));
  if (!existsSync(imageDir))
    throw new Error(
      `The system image is missing. Install it first: sdkmanager '${IMAGE}'`,
    );
  return readySnapshotName({
    recipe: READY_RECIPE,
    apkSha256,
    emulatorRevision: await revision(join(androidHome, "emulator")),
    image: IMAGE,
    imageRevision: await revision(imageDir),
    flags: EMULATOR_FLAGS,
  });
}

interface Run {
  avd: string;
  logFile: string;
  /** The process that spawns the emulator. The Memory Guard spares an emulator whose holder is alive. */
  holder: number;
  signal: AbortSignal;
}

/** The emulator is a child of this process, not detached, so that it stays a descendant of the admitted run. */
async function boot(flags: readonly string[], run: Run): Promise<Booted> {
  const { logFile, signal } = run;
  await waitUntilNoEmulator(signal);
  await using stack = new AsyncDisposableStack();
  let failure: Error | undefined;
  const child = spawn(
    `${androidHome}/emulator/emulator`,
    [
      "-avd",
      run.avd,
      ...EMULATOR_FLAGS,
      "-port",
      String(EMULATOR_PORT),
      ...flags,
    ],
    { env: androidEnv, stdio: ["ignore", "pipe", "pipe"] },
  );
  child.on("error", (error) => {
    failure ??= error;
  });
  const { pid } = child;
  if (pid === undefined)
    throw new Error(`The emulator did not start; see ${logFile}`);
  let recorded = false;
  const exited = new Promise<void>((done) =>
    child.once("exit", () => {
      if (recorded) removeEmulator(desktopStateDir(), pid);
      done();
    }),
  );
  const within = (ms: number) =>
    Promise.race([exited.then(() => true), delay(ms, false, { ref: false })]);
  const onAbort = () => {
    child.kill("SIGTERM");
  };
  signal.addEventListener("abort", onAbort, { once: true });
  const stopGently = async () => {
    signal.removeEventListener("abort", onAbort);
    if (child.exitCode !== null || child.signalCode !== null) return;
    // A SIGKILL makes the emulator delete the loaded snapshot at its next boot.
    const killed = await adb(["emu", "kill"]).then(
      () => true,
      () => false,
    );
    if (killed && (await within(30_000))) return;
    child.kill("SIGTERM");
    if (await within(10_000)) return;
    child.kill("SIGKILL");
    await exited;
  };
  stack.defer(stopGently);
  recordEmulator(desktopStateDir(), {
    pid,
    holder: run.holder,
    avd: run.avd,
    startedMs: Temporal.Now.instant().epochMilliseconds,
  });
  recorded = true;
  const log = createWriteStream(logFile, { fd: openSync(logFile, "a") });
  log.on("error", (error) => {
    failure ??= error;
  });
  stack.defer(() => {
    log.end();
  });
  let output = "";
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      log.write(chunk);
    });
  const until = performance.now() + 240_000;
  for (;;) {
    signal.throwIfAborted();
    if (failure) throw failure;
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
  signal: AbortSignal,
) {
  const until = performance.now() + 120_000;
  for (;;) {
    signal.throwIfAborted();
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
  await untilDevice(
    ["shell", "am", "get-started-user-state", "0"],
    (state) => state.includes("RUNNING_UNLOCKED"),
    run.signal,
  );
  // The snapshot keeps these firewall rules. A rule set after a load comes too late to stop the downloads.
  await adb(["shell", "cmd", "connectivity", "set-chain3-enabled", "true"]);
  for (const name of OFFLINE_PACKAGES)
    await adb([
      "shell",
      "cmd",
      "connectivity",
      "set-package-networking-enabled",
      "false",
      name,
    ]);
  await adb(["install", "-r", apk], 120_000);
  await adb([
    "shell",
    `echo 'chrome ${CHROME_FLAGS.join(" ")}' > ${CHROME_COMMAND_LINE}`,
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
  await untilDevice(
    ["shell", "cat", "/proc/net/unix"],
    (sockets) => sockets.includes("webview_devtools_remote_"),
    run.signal,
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

export async function startEmulator({
  apk,
  logFile,
  signal,
}: {
  apk: { path: string; sha256: string };
  logFile: string;
  signal: AbortSignal;
}): Promise<Emulator> {
  const name = await currentReadyName(apk.sha256);
  const avd = readyAvd(name);
  const run = { avd, logFile, holder: process.pid, signal };
  await ensureAvd(avd);
  const snapshot = join(avdHome, `${avd}.avd`, "snapshots", name);
  const started = performance.now();
  const seconds = () => ((performance.now() - started) / 1000).toFixed(1);
  let reason = "it does not exist";
  let loaded: Booted | undefined;
  if (existsSync(snapshot)) {
    loaded = await boot(["-snapshot", name, "-no-snapshot-save"], run).catch(
      (error: unknown) => {
        if (!(error instanceof EmulatorExitError) || signal.aborted)
          throw error;
        rmSync(snapshot, { recursive: true, force: true });
        reason = `the emulator stopped while it loaded the snapshot (${error.exit})`;
        return undefined;
      },
    );
  }
  if (loaded) {
    await using owned = new AsyncDisposableStack();
    owned.use(loaded);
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
      owned.move();
      return loaded;
    }
    reason = problems.join(", ");
  }
  signal.throwIfAborted();
  const made = await makeReadySnapshot(name, apk.path, run);
  console.log(
    `Android emulator: made ${name} in ${seconds()} s, because ${reason}`,
  );
  return made;
}

/** Stops each emulator that a holder recorded and left running, and waits until it is gone. */
export async function stopEmulatorsOf(holder: number): Promise<void> {
  const dir = desktopStateDir();
  const table = readProcessTable(Temporal.Now.instant().epochMilliseconds);
  for (const [pid, record] of emulatorRecords(dir)) {
    if (record.holder !== holder) continue;
    if (isE2eAvd(zotlitAvd(table.get(pid)?.command ?? ""))) {
      process.kill(pid, "SIGTERM");
      const until = performance.now() + 30_000;
      while (isAlive(pid) && performance.now() < until) await delay(100);
      if (isAlive(pid)) process.kill(pid, "SIGKILL");
    }
    removeEmulator(dir, pid);
  }
}
