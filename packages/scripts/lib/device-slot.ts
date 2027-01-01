import type { Emulator } from "#android-emulator";
import type {
  Admission,
  DesktopSlot,
  DesktopSlotOptions,
  DesktopSlotStatus,
  QueueTicket,
  SlotOwner,
  SlotRace,
} from "#desktop-slot";
import type { DeviceRun, LeaveOutcome } from "#device-history";
import type { KeptBuildStatus } from "#kept-builds";
import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import { mkdir, readdir, readFile, rename } from "node:fs/promises";
import { connect } from "node:net";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

import { admissionWaitMs, desktopStateDir } from "@zotlit/config/memory-gate";
import { regex } from "@zotlit/config/regex";

import {
  obsidianApk,
  pinnedObsidianApk,
  SERIAL,
  startEmulator,
  stopEmulatorsOf,
} from "#android-emulator";
import {
  acquireDesktopSlot,
  describeHolder,
  describeWaiter,
  DesktopSlotBlockedError,
  evictDesktopSlot,
  findLiveHolder,
  readDesktopSlotStatus,
  recordDesktopSlotGroup,
  reportDesktopProgress,
  SLOT_HOST,
} from "#desktop-slot";
import {
  HISTORY_FILE,
  recordHold,
  recordLeft,
  shortCommand,
} from "#device-history";
import { isErrnoException } from "#errno";
import {
  describeHoldTime,
  describeKeptBuild,
  readKeptBuilds,
  withDistance,
} from "#kept-builds";
import { killGroup } from "#process-group";

export const DEVICE_SLOT_ENV = "ZOTLIT_DEVICE_SLOT";
export const DEVICE_DIR_ENV = "ZOTLIT_DEVICE_DIR";
export const TEST_DEVICES_ENV = "ZOTLIT_TEST_DEVICES";
export const EXIT_DEVICE_UNREACHABLE = 69;
export const MEASURE_SILENCE_MS = 15 * 60_000;
export const EMULATOR_DEVICE = "emulator";
/** A forgotten hold gives the device back, and the emulator about 3.4 GiB of RAM. */
export const MANUAL_HOLD_CAP_MS = 30 * 60_000;
const EMULATOR_NAME = "Android emulator";
const SIMULATOR = "ios-simulator";
const SIMULATOR_NAME = "iOS simulator";

const APPLE = "1452";
const GOOGLE = "6353";
const REDISCOVERY_MS = 15_000;
const REATTACH_MS = 10_000;
const USBMUXD = "/var/run/usbmuxd";
const HANDOVER = join(
  import.meta.dirname,
  "../../../.agents/skills/obsidian-debug-mobile/scripts/handover.mjs",
);
/** handover.mjs ends itself after the longest path of its steps (LIMIT_SECONDS); this ends one that a blocking call holds. The waiter at the head of the queue evicts a holder 2 min after its Lease, also in its end, and the next begin does an end that did not finish. */
const HANDOVER_WATCHDOG_MS = 670_000;
const USBMUX_LIST = `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>MessageType</key><string>ListDevices</string><key>ClientVersionString</key><string>device-slot</string><key>ProgName</key><string>device-slot</string></dict></plist>`;

export interface Device {
  serial: string;
  platform: "android" | "ios";
  name: string;
  link?: string;
  location?: number;
  usbmuxdDropMacLocalTime?: string;
}

export type DeviceWish =
  | { kind: "exact"; query: string }
  | { kind: "class"; platform: Device["platform"] };

export type HandoverPhase = "begin" | "end";

/** Serial to name; undefined when the owner wrote no list. */
export type Offer = ReadonlyMap<string, string> | undefined;

export interface DeviceHost {
  run: (command: string, args: readonly string[]) => Promise<string>;
  offered: () => Promise<Offer>;
  handOver: (
    phase: HandoverPhase,
    hold: { token: string; slotDir: string },
  ) => Promise<void>;
  usbmux: () => Promise<string>;
  sleep: (ms: number) => Promise<void>;
  reenumerate: (location: number) => Promise<void>;
}

export const DEVICE_HOST: DeviceHost = {
  run,
  offered: readOffer,
  handOver,
  usbmux: listUsbmux,
  sleep: (ms) => delay(ms),
  reenumerate: async (location) => {
    await run(await usbReenumerateTool(), [String(location)]);
  },
};

async function run(command: string, args: readonly string[]): Promise<string> {
  return (await promisify(execFile)(command, args, { maxBuffer: 1 << 26 }))
    .stdout;
}

async function handOver(
  phase: HandoverPhase,
  { token, slotDir }: { token: string; slotDir: string },
): Promise<void> {
  await new Promise<void>((resolve) => {
    const child = spawn(process.execPath, [HANDOVER, phase], {
      stdio: ["ignore", "inherit", "inherit"],
      env: {
        ...process.env,
        [DEVICE_SLOT_ENV]: token,
        [DEVICE_DIR_ENV]: dirname(slotDir),
      },
      detached: true,
    });
    let timedOut = false;
    const endGroup = () => {
      if (child.pid !== undefined) killGroup(child.pid);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      endGroup();
    }, HANDOVER_WATCHDOG_MS);
    process.on("exit", endGroup);
    const done = () => {
      clearTimeout(timer);
      process.off("exit", endGroup);
      resolve();
    };
    if (child.pid !== undefined) {
      recordDesktopSlotGroup(token, child.pid, { dir: slotDir }).catch(
        (error: unknown) => {
          console.error(
            `Device Slot: the slot has no record of the process group of the ${phase}, so an evict does not end it: ${(error as Error).message}.`,
          );
        },
      );
    }
    child.on("error", (error) => {
      console.error(
        `Device Slot: the ${phase} of the hold did not run: ${error.message}.`,
      );
      done();
    });
    child.on("close", (_code, signal) => {
      endGroup();
      if (signal)
        console.error(
          `Device Slot: the ${phase} of the hold ended with ${signal}${timedOut ? ` after ${HANDOVER_WATCHDOG_MS / 1000} s` : ""}; the next hold of this phone does its work at its begin.`,
        );
      done();
    });
  });
}

export function holdsEmulator({ dir }: Pick<DesktopSlot, "dir">): boolean {
  return basename(dir) === SERIAL;
}

/** A holder that ends with no end leaves it to the begin of the next hold. */
export async function endDeviceHold(
  slot: Pick<DesktopSlot, "owner" | "dir" | "reused">,
  host: DeviceHost = DEVICE_HOST,
): Promise<void> {
  if (slot.reused || holdsEmulator(slot)) return;
  await host.handOver("end", { token: slot.owner.token, slotDir: slot.dir });
}

/** The list of the phones that their owner offers for tests. It is on the Mac, not in the repository: it names the serials of the owner's phones. */
export function testDevicesFile(): string {
  return (
    process.env[TEST_DEVICES_ENV] ||
    join(homedir(), ".config/zotlit/test-devices.json")
  );
}

async function readOffer(): Promise<Offer> {
  const path = testDevicesFile();
  const text = await readFile(path, "utf8").catch((error: unknown) => {
    if (isErrnoException(error, "ENOENT")) return undefined;
    throw error;
  });
  if (text === undefined) return undefined;
  const shape = `${path} must be a JSON object of serial to name, such as {"<serial>": "Pixel 7a"}`;
  let list: unknown;
  try {
    list = JSON.parse(text);
  } catch (error) {
    throw new Error(`${shape}; it is not JSON: ${(error as Error).message}.`);
  }
  if (
    typeof list !== "object" ||
    list === null ||
    Array.isArray(list) ||
    Object.values(list).some((name) => typeof name !== "string")
  ) {
    throw new Error(`${shape}.`);
  }
  return new Map(Object.entries(list as Record<string, string>));
}

function notOffered(offer: Offer): string {
  const why = offer
    ? "its owner did not offer it for tests"
    : "its owner offered no phone for tests";
  return `${why}. The Device Slot holds only a phone that ${testDevicesFile()} lists, as {"<serial>": "<name>"}. Only the owner of a phone adds it there; hold no other phone`;
}

function namedByOffer(
  devices: readonly Device[],
  offer: Offer,
): (Device & { offered: boolean })[] {
  return devices.map((device) => ({
    ...device,
    name: offer?.get(device.serial) ?? device.name,
    offered: offer?.has(device.serial) ?? false,
  }));
}

export class DeviceUnreachableError extends Error {
  readonly exitCode = EXIT_DEVICE_UNREACHABLE;
}

export function deviceStateDir(): string {
  return (
    process.env[DEVICE_DIR_ENV] || `/tmp/zotlit-device-${process.getuid?.()}`
  );
}

export function deviceAdmission(
  { serial, name }: Pick<Device, "serial" | "name">,
  dir = deviceStateDir(),
): Admission {
  return {
    dir: () => join(dir, serial),
    tokenEnv: DEVICE_SLOT_ENV,
    memoryGate: false,
    display: false,
    givesNoticeByDefault: false,
    slotName: `Device Slot of ${name}`,
    queueName: "Device Queue",
    onFree: (owner, freed) => {
      recordHold(dir, owner, freed);
    },
  };
}

/** The admission of the Emulator Slot. It passes the Memory Gate of the machine, so the gate and the Memory Guard count the emulator. */
export function emulatorAdmission(dir = deviceStateDir()): Admission {
  return {
    ...deviceAdmission({ serial: SERIAL, name: EMULATOR_NAME }, dir),
    memoryGate: true,
    gateDir: desktopStateDir,
    slotName: "Emulator Slot",
  };
}

export function simulatorAdmission(dir = deviceStateDir()): Admission {
  return {
    ...deviceAdmission({ serial: SIMULATOR, name: SIMULATOR_NAME }, dir),
    memoryGate: true,
    gateWidth: 2,
    gateDir: desktopStateDir,
    slotName: "Simulator Slot",
  };
}

export function isEmulatorQuery(query: string): boolean {
  return query === EMULATOR_DEVICE || query === SERIAL;
}

export function deviceWish(query: string): DeviceWish {
  return query === "ios" || query === "android"
    ? { kind: "class", platform: query }
    : { kind: "exact", query };
}

export type EmulatorState = "idle" | "booting" | "running" | "unheld";

export function emulatorState(
  link: string | undefined,
  held: boolean,
): EmulatorState {
  if (held) return link === "device" ? "running" : "booting";
  return link === undefined ? "idle" : "unheld";
}

const USB_NAME = regex('"USB Product Name" = "(?<name>[^"]*)"');
const USB_SERIAL = regex('"USB Serial Number" = "(?<serial>[^"]*)"');
const USB_VENDOR = regex('"idVendor" = (?<vendor>\\d+)');
const USB_LOCATION = regex('"locationID" = (?<location>\\d+)');
const ADB_LINE = regex("^(?<serial>\\S+)\\s+(?<state>\\S+)");
const ADB_MODEL = regex("\\smodel:(?<model>\\S+)");
const MUX_SERIAL = regex(
  "<key>SerialNumber</key>\\s*<string>(?<serial>[^<]*)</string>",
);

export function parseUsbPhones(ioreg: string): Omit<Device, "link">[] {
  return ioreg
    .split("+-o ")
    .flatMap((entry): ReturnType<typeof parseUsbPhones> => {
      const name = USB_NAME.exec(entry)?.groups.name;
      const serial = USB_SERIAL.exec(entry)?.groups.serial;
      const vendor = USB_VENDOR.exec(entry)?.groups.vendor;
      const found = USB_LOCATION.exec(entry)?.groups.location;
      const location = found === undefined ? {} : { location: Number(found) };
      if (!name || !serial) return [];
      if (vendor === GOOGLE) {
        return [{ serial, platform: "android", name, ...location }];
      }
      if (vendor === APPLE && /^i(?:Phone|Pad)/.test(name)) {
        return [{ serial: udidOf(serial), platform: "ios", name, ...location }];
      }
      return [];
    });
}

/** USB gives the UDID of a current iPhone without the dash that usbmuxd writes. */
function udidOf(serial: string): string {
  return serial.length === 24
    ? `${serial.slice(0, 8)}-${serial.slice(8)}`
    : serial;
}

export function parseAdbDevices(
  text: string,
): { serial: string; name: string; state: string }[] {
  return text.split("\n").flatMap((line) => {
    if (line.startsWith("List of") || line.startsWith("*")) return [];
    const found = ADB_LINE.exec(line);
    if (!found) return [];
    const { serial, state } = found.groups;
    const model = ADB_MODEL.exec(line)?.groups.model;
    return [
      {
        serial,
        state,
        name: serial.startsWith("emulator-")
          ? "Android emulator"
          : (model?.replaceAll("_", " ") ?? "Android phone"),
      },
    ];
  });
}

export function parseUsbmuxSerials(plist: string): string[] {
  return plist
    .split("<key>Properties</key>")
    .slice(1)
    .filter((entry) =>
      /<key>ConnectionType<\/key>\s*<string>USB<\/string>/.test(entry),
    )
    .flatMap((entry) => MUX_SERIAL.exec(entry)?.groups.serial ?? []);
}

export async function readDevices(
  host: DeviceHost = DEVICE_HOST,
): Promise<Device[]> {
  const [usb, adb, mux] = await Promise.all([
    host
      .run("ioreg", ["-r", "-c", "IOUSBHostDevice", "-w0", "-l", "-d", "1"])
      .then(parseUsbPhones, () => []),
    host.run("adb", ["devices", "-l"]).then(parseAdbDevices, () => []),
    host.usbmux().then(parseUsbmuxSerials, () => []),
  ]);
  const devices = new Map<string, Device>(
    usb.map((phone) => [phone.serial, phone]),
  );
  for (const { serial, name, state } of adb) {
    devices.set(serial, {
      ...devices.get(serial),
      serial,
      platform: "android",
      name: devices.get(serial)?.name ?? name,
      link: state,
    });
  }
  for (const serial of mux) {
    const name = devices.get(serial)?.name ?? "iPhone";
    devices.set(serial, {
      ...devices.get(serial),
      serial,
      platform: "ios",
      name,
      link: "device",
    });
  }
  return [...devices.values()];
}

export function linkProblem(device: Device): string | undefined {
  if (device.link === "device") return undefined;
  if (device.platform === "ios") {
    const when = device.usbmuxdDropMacLocalTime
      ? ` at ${device.usbmuxdDropMacLocalTime} (Mac time)`
      : "";
    return `its USB device is on the Mac, but usbmuxd dropped its link${when}. Run pnpm device-slot repair: it attaches the phone again with no cable. If repair cannot, the owner connects the cable again`;
  }
  if (device.link === undefined) {
    return "the cable is in, but adb does not list the phone. Run pnpm device-slot repair; if adb still does not list it, the owner turns on USB debugging";
  }
  if (device.link === "unauthorized") {
    return 'the owner accepts "Allow USB debugging?" on the phone';
  }
  return `adb reports it as ${device.link}. Run pnpm device-slot repair`;
}

export function findDevice(devices: readonly Device[], query: string): Device {
  const device = pickDevice(devices, query);
  if (linkProblem(device))
    throw new DeviceUnreachableError(unreachable(device));
  return device;
}

function unreachable(device: Device): string {
  return `${label(device)} is not reachable: ${linkProblem(device)}.`;
}

function matching<T extends Device>(devices: readonly T[], query: string): T[] {
  const wanted = query.toLowerCase();
  const exact = devices.filter(({ serial }) => serial === query);
  return exact.length > 0
    ? exact
    : devices.filter(({ name }) => name.toLowerCase().includes(wanted));
}

export function offeredDevice(
  devices: readonly Device[],
  query: string,
  offer: Offer,
): Device {
  const named = namedByOffer(devices, offer);
  const others = matching(
    named.filter(({ offered }) => !offered),
    query,
  );
  const offered = named
    .filter(({ offered }) => offered)
    .map(({ offered: _offered, ...device }) => device);
  if (others.length > 0 && matching(offered, query).length === 0)
    throw new DeviceUnreachableError(
      `${others.map(label).join(", ")}: ${notOffered(offer)}.`,
    );
  return pickDevice(offered, query);
}

function pickDevice(devices: readonly Device[], query: string): Device {
  const found = matching(devices, query);
  const [device] = found;
  if (!device || found.length > 1) {
    const listed = (device ? found : devices).map(label).join(", ");
    throw new DeviceUnreachableError(
      device
        ? `"${query}" names ${found.length} devices; give one serial: ${listed}.`
        : `"${query}" is not connected to this Mac. Connected: ${listed || "no device"}.`,
    );
  }
  return device;
}

function isDroppedIphone(device: Device): boolean {
  return device.platform === "ios" && device.link !== "device";
}

function canReattach(device: Device): device is Device & { location: number } {
  return isDroppedIphone(device) && device.location !== undefined;
}

/**
 * usbmuxd attaches an iPhone only when its USB interface appears, so after
 * it drops the link it waits for a new plug. A re-enumeration is that plug.
 */
export async function reattachIphones(
  devices: readonly Device[],
  host: DeviceHost = DEVICE_HOST,
): Promise<Device[]> {
  const dropped = devices.filter(canReattach);
  if (dropped.length === 0) return [...devices];
  await Promise.all(
    dropped.map((device) =>
      host.reenumerate(device.location).catch((error: unknown) => {
        console.error(
          `Device Slot: could not attach ${label(device)} again: ${(error as Error).message}`,
        );
      }),
    ),
  );
  let now = await readDevices(host);
  const waiting = () =>
    dropped.some(({ serial }) =>
      now.some((device) => device.serial === serial && isDroppedIphone(device)),
    );
  for (let waited = 0; waiting() && waited < REATTACH_MS; waited += 1000) {
    await host.sleep(1000);
    now = await readDevices(host);
  }
  return now;
}

const DROP_LINE = regex(
  "^(?<time>\\S+ \\S+?)(?:\\.\\d+)? .*device disconnected: \\d+-(?<serial>[^@\\s]+)@",
);

export async function readDropTimes(
  devices: readonly Device[],
  host: DeviceHost = DEVICE_HOST,
): Promise<Device[]> {
  if (!devices.some(isDroppedIphone)) return [...devices];
  const log = await host
    .run("/usr/bin/log", [
      "show",
      "--last",
      "1d",
      "--info",
      "--style",
      "compact",
      "--predicate",
      'process == "usbmuxd" AND eventMessage CONTAINS "device disconnected"',
    ])
    .catch(() => "");
  const last = new Map<string, string>();
  for (const line of log.split("\n")) {
    const found = DROP_LINE.exec(line);
    if (found) last.set(found.groups.serial, found.groups.time);
  }
  return devices.map((device) => {
    const time = isDroppedIphone(device) ? last.get(device.serial) : undefined;
    return time ? { ...device, usbmuxdDropMacLocalTime: time } : device;
  });
}

const TOOL_SOURCE = join(import.meta.dirname, "usb-reenumerate.c");
const TOOL_CACHE = join(
  import.meta.dirname,
  "../../../node_modules/.cache/device-slot",
);

async function usbReenumerateTool(): Promise<string> {
  const source = await readFile(TOOL_SOURCE);
  const hash = createHash("sha256").update(source).digest("hex").slice(0, 12);
  const tool = join(TOOL_CACHE, `usb-reenumerate-${hash}`);
  if (existsSync(tool)) return tool;
  await mkdir(TOOL_CACHE, { recursive: true });
  const built = `${tool}.${process.pid}`;
  await run("cc", [
    "-O1",
    "-framework",
    "IOKit",
    "-framework",
    "CoreFoundation",
    "-o",
    built,
    TOOL_SOURCE,
  ]);
  await rename(built, tool);
  return tool;
}

function label({ name, serial }: Pick<Device, "name" | "serial">): string {
  return `${name} (${serial})`;
}

async function runOf(
  devices: readonly Device[],
  {
    wish,
    options,
    offer,
  }: {
    wish: DeviceWish["kind"];
    options: DesktopSlotOptions;
    offer?: Offer;
  },
): Promise<DeviceRun> {
  const host = options.host ?? SLOT_HOST;
  const worktree = options.worktree ?? (await host.worktree());
  return {
    wish: { kind: wish, platform: devices[0]!.platform },
    command: shortCommand(options.command ?? "a command with no name", {
      worktree,
      names: [
        ...(offer ?? []),
        ...devices.map(({ serial, name }) => [serial, name] as const),
      ],
    }),
    worktree,
    session: process.env.CLAUDE_CODE_SESSION_ID,
    queuedAt: Temporal.Instant.fromEpochMilliseconds(host.now()).toString(),
  };
}

function holderPlace({ worktree, session }: DeviceRun): string {
  return session ? `${worktree} (session ${session.slice(0, 8)})` : worktree;
}

/** The emulator is not in adb before its boot, so this reads no device list. */
export async function acquireEmulatorSlot(
  options: DesktopSlotOptions,
  { dir = deviceStateDir() }: { dir?: string } = {},
): Promise<DesktopSlot> {
  return await acquireVirtualSlot(EMULATOR, options, dir);
}

export async function acquireSimulatorSlot(
  options: DesktopSlotOptions,
): Promise<DesktopSlot> {
  return await acquireVirtualSlot(IOS_SIMULATOR, options, deviceStateDir());
}

async function acquireVirtualSlot(
  device: Device,
  options: DesktopSlotOptions,
  dir: string,
): Promise<DesktopSlot> {
  const run = await runOf([device], { wish: "exact", options });
  const taken = await takeFirstFree(
    [device],
    { worktree: holderPlace(run), ...options },
    { dir, run },
  );
  return taken.slot;
}

export async function startHeldEmulator(
  signal: AbortSignal,
  dir = deviceStateDir(),
): Promise<Emulator> {
  const logFile = join(emulatorAdmission(dir).dir(), "emulator.log");
  rmSync(logFile, { force: true });
  console.error(
    `Emulator Slot: starting ${EMULATOR_NAME} ${SERIAL}; its log is ${logFile}.`,
  );
  return await startEmulator({
    apk: await obsidianApk(await pinnedObsidianApk()),
    logFile,
    signal,
  });
}

export function reportEmulatorProgress(
  what: string,
  dir = deviceStateDir(),
): void {
  reportDesktopProgress(what, {
    dir: emulatorAdmission(dir).dir(),
    tokenEnv: DEVICE_SLOT_ENV,
  });
}

export function reportSimulatorProgress(what: string): void {
  reportDesktopProgress(what, {
    dir: simulatorAdmission().dir(),
    tokenEnv: DEVICE_SLOT_ENV,
  });
}

const EMULATOR: Device = {
  serial: SERIAL,
  platform: "android",
  name: EMULATOR_NAME,
  link: "device",
};

const IOS_SIMULATOR: Device = {
  serial: SIMULATOR,
  platform: "ios",
  name: SIMULATOR_NAME,
  link: "device",
};

async function wishedByPreference(
  wish: DeviceWish,
  { measures, host }: { measures: boolean; host: DeviceHost },
): Promise<Device[]> {
  if (wish.kind === "exact" && isEmulatorQuery(wish.query)) return [EMULATOR];
  const devices = (await readDevices(host)).filter(
    ({ serial }) => serial !== SERIAL,
  );
  const offer = await host.offered();
  if (wish.kind === "exact") {
    const device = offeredDevice(devices, wish.query, offer);
    if (!canReattach(device))
      findDevice(await readDropTimes([device], host), wish.query);
    return [device];
  }
  const { platform } = wish;
  const offered = namedByOffer(devices, offer).filter(
    (device) => device.offered && device.platform === platform,
  );
  const usable = [
    ...offered
      .filter((device) => canReattach(device) || !linkProblem(device))
      .toSorted(ipadBeforeIphone),
    ...(platform === "android" && !measures ? [EMULATOR] : []),
  ];
  if (usable.length > 0) return usable;
  throw new DeviceUnreachableError(
    offered.length > 0
      ? (await readDropTimes(offered, host)).map(unreachable).join("\n")
      : `No ${platform} device for tests is connected to this Mac. Connected: ${devices.map(label).join(", ") || "no device"}. The Device Slot holds only a phone that ${testDevicesFile()} lists.`,
  );
}

function ipadBeforeIphone(a: Device, b: Device): number {
  const isIpad = ({ name }: Device) => name.toLowerCase().includes("ipad");
  return Number(isIpad(b)) - Number(isIpad(a));
}

function admissionOf(device: Device, dir: string): Admission {
  if (device.serial === SERIAL) return emulatorAdmission(dir);
  if (device.serial === SIMULATOR) return simulatorAdmission(dir);
  return deviceAdmission(device, dir);
}

async function heldByOuterRun(
  devices: readonly Device[],
  { host = SLOT_HOST }: DesktopSlotOptions,
  dir: string,
): Promise<Device | undefined> {
  const token = host.env[DEVICE_SLOT_ENV];
  if (!token) return undefined;
  for (const device of devices) {
    const slotDir = admissionOf(device, dir).dir();
    if (await findLiveHolder(token, { dir: slotDir, host })) return device;
  }
  return undefined;
}

interface TakenDevice {
  device: Device;
  slot: DesktopSlot;
}

async function takeFirstFree(
  devices: readonly Device[],
  options: DesktopSlotOptions,
  { dir, run }: { dir: string; run: DeviceRun },
): Promise<TakenDevice> {
  const race: SlotRace = { token: randomUUID(), won: new AbortController() };
  const { now, onExit } = options.host ?? SLOT_HOST;
  const leave = (outcome: LeaveOutcome) => {
    if (race.won.signal.aborted) return;
    recordLeft(dir, {
      token: race.token,
      ...run,
      waitedFor: devices.map(({ name }) => name),
      leftAt: Temporal.Instant.fromEpochMilliseconds(now()).toString(),
      outcome,
    });
  };
  const offExit = onExit((code) => {
    leave({ kind: "exit", code });
  });
  const tries: Promise<TakenDevice | { error: Error }>[] = [];
  for (const device of devices) {
    const waitsOrEnds = Promise.withResolvers<void>();
    tries.push(
      acquireDesktopSlot({
        ...options,
        race,
        run: { ...run, device: device.name },
        admission: admissionOf(device, dir),
        whileWaiting: async () => {
          waitsOrEnds.resolve();
          await options.whileWaiting?.();
        },
      })
        .then(
          (slot) => ({ device, slot }),
          (error: unknown) => ({ error: error as Error }),
        )
        .finally(waitsOrEnds.resolve),
    );
    await waitsOrEnds.promise;
    if (race.won.signal.aborted) break;
  }
  const ends = await Promise.all(tries);
  offExit();
  const taken = ends.find((end) => "slot" in end);
  if (taken) return taken;
  const errors = ends.flatMap((end) => ("error" in end ? [end.error] : []));
  const fault = errors.find(
    (error) => !(error instanceof DesktopSlotBlockedError),
  );
  leave({ kind: fault ? "error" : "deadline" });
  throw (
    fault ??
    new DesktopSlotBlockedError(errors.map(({ message }) => message).join("\n"))
  );
}

/** Takes the slot of a device and runs the begin of the hold. The query is a name, a serial, or ios or android for the first free device of that platform. Only a manual hold can get the emulator for android: a number that the emulator gives does not count. Run endDeviceHold before the release, as run and holdDevice do. */
export async function acquireDeviceSlot(
  query: string,
  options: DesktopSlotOptions,
  {
    host = DEVICE_HOST,
    dir = deviceStateDir(),
  }: { host?: DeviceHost; dir?: string } = {},
): Promise<DesktopSlot> {
  const wish = deviceWish(query);
  const wished = await wishedByPreference(wish, {
    measures: !options.manual,
    host,
  });
  const outer = await heldByOuterRun(wished, options, dir);
  const run = await runOf(wished, {
    wish: wish.kind,
    options,
    offer: await host.offered(),
  });
  const worktree = holderPlace(run);
  const deadline = SLOT_HOST.now() + (options.waitMs ?? admissionWaitMs());
  let { waitMs } = options;
  let left = outer ? [outer] : wished;
  for (;;) {
    const { device, slot } = await takeFirstFree(
      left,
      { ...options, worktree, waitMs },
      { dir, run },
    );
    try {
      if (canReattach(device))
        findDevice(
          await readDropTimes(await reattachIphones([device], host), host),
          device.serial,
        );
    } catch (error) {
      slot.commandEnded({ kind: "unreachable" });
      slot.release();
      left = left.filter((each) => each !== device);
      if (left.length === 0) throw error;
      console.error(`Device Slot: ${(error as Error).message}`);
      waitMs = Math.max(0, deadline - SLOT_HOST.now());
      continue;
    }
    if (device.platform === "android")
      process.env.ANDROID_SERIAL = device.serial;
    else process.env.PYMOBILEDEVICE3_UDID = device.serial;
    const emulator = device.serial === SERIAL;
    console.error(
      `${emulator ? "Emulator Slot" : "Device Slot"}: ${label(device)} is yours for this command.`,
    );
    if (!slot.reused && !emulator)
      await host.handOver("begin", {
        token: slot.owner.token,
        slotDir: slot.dir,
      });
    return slot;
  }
}

export async function holdDevice(
  query: string,
  options: DesktopSlotOptions,
  context: { host?: DeviceHost; dir?: string } = {},
): Promise<AsyncDisposable> {
  const slot = await acquireDeviceSlot(query, options, context);
  slot.commandStarts();
  return {
    [Symbol.asyncDispose]: async () => {
      slot.commandEnded({ kind: "released" });
      try {
        await endDeviceHold(slot, context.host);
      } finally {
        slot.release();
      }
    },
  };
}

export interface DeviceStatus {
  serial: string;
  name: string;
  device?: Device;
  problem?: string;
  screen?: string;
  /** Set for the emulator of the Emulator Slot only. */
  emulator?: EmulatorState;
  notOffered?: string;
  kept?: { builds: KeptBuildStatus[]; lastReadAt: string } | "unknown";
  slot: DesktopSlotStatus;
}

async function usedSerials(dir: string): Promise<string[]> {
  const names = await readdir(dir).catch(() => []);
  return names.filter((name) => !name.startsWith(HISTORY_FILE));
}

export async function readDeviceStatus({
  host = DEVICE_HOST,
  dir = deviceStateDir(),
}: { host?: DeviceHost; dir?: string } = {}): Promise<DeviceStatus[]> {
  const offer = await host.offered();
  const listed = await readDropTimes(await readDevices(host), host);
  const devices = namedByOffer(
    listed.filter(({ serial }) => serial !== SERIAL),
    offer,
  );
  const known = new Set([
    SERIAL,
    SIMULATOR,
    ...devices.map(({ serial }) => serial),
  ]);
  const emulator = (async (): Promise<DeviceStatus> => {
    const slot = await readDesktopSlotStatus({
      admission: emulatorAdmission(dir),
    });
    const state = emulatorState(
      listed.find(({ serial }) => serial === SERIAL)?.link,
      slot.holders.some(({ alive }) => alive),
    );
    return {
      serial: SERIAL,
      name: EMULATOR_NAME,
      emulator: state,
      ...(state === "running"
        ? { screen: await androidScreen(SERIAL, host) }
        : {}),
      slot,
    };
  })();
  const simulator = (async (): Promise<DeviceStatus> => ({
    serial: SIMULATOR,
    name: SIMULATOR_NAME,
    screen: "it runs for the holder of the Simulator Slot",
    slot: await readDesktopSlotStatus({ admission: simulatorAdmission(dir) }),
  }))();
  const connected = devices.map(async ({ offered, ...device }) => {
    if (!offered) {
      return {
        serial: device.serial,
        name: device.name,
        device,
        notOffered: notOffered(offer),
        slot: await readDesktopSlotStatus({
          admission: deviceAdmission(device, dir),
        }),
      };
    }
    const problem = linkProblem(device);
    return {
      serial: device.serial,
      name: device.name,
      device,
      problem,
      screen:
        problem === undefined && device.platform === "android"
          ? await androidScreen(device.serial, host)
          : undefined,
      kept: await keptStatus(join(dir, device.serial), host),
      slot: await readDesktopSlotStatus({
        admission: deviceAdmission(device, dir),
      }),
    };
  });
  const gone = (await usedSerials(dir))
    .filter((serial) => !known.has(serial))
    .map(async (serial) => ({
      serial,
      name: "Device",
      problem: "it is not connected to this Mac",
      slot: await readDesktopSlotStatus({
        admission: deviceAdmission({ serial, name: serial }, dir),
      }),
    }));
  return [
    ...(await Promise.all(connected)),
    await emulator,
    ...[await simulator, ...(await Promise.all(gone))].filter(
      ({ slot }) => slot.holders.length > 0 || slot.waiters.length > 0,
    ),
  ];
}

async function keptStatus(
  slotDir: string,
  host: DeviceHost,
): Promise<DeviceStatus["kept"]> {
  const record = await readKeptBuilds(slotDir);
  if (!record) return "unknown";
  return {
    ...record,
    builds: await Promise.all(
      record.builds.map((build) => withDistance(build, host.run)),
    ),
  };
}

async function androidScreen(
  serial: string,
  host: DeviceHost,
): Promise<string> {
  let text: string;
  try {
    text = await host.run("adb", [
      "-s",
      serial,
      "shell",
      "dumpsys power | grep mWakefulness=; dumpsys activity activities | grep topResumedActivity; true",
    ]);
  } catch (error) {
    const cause = (error as Error).message.trim().split("\n").at(-1);
    return `adb could not read the screen: ${cause}`;
  }
  if (!text.includes("mWakefulness=Awake")) return "the screen is off";
  return text.includes("md.obsidian/")
    ? "Obsidian is in front"
    : "Obsidian is not in front";
}

const EMULATOR_STATES: Record<EmulatorState, string> = {
  idle: `idle: it runs only while a holder has the Emulator Slot; pnpm device-slot run --device ${EMULATOR_DEVICE} -- <command> starts it`,
  booting: "booting for the holder of the Emulator Slot",
  running: "running for the holder of the Emulator Slot",
  unheld:
    "running, but no holder of the Emulator Slot started it; the next holder waits until it stops",
};

function describeLink({
  problem,
  screen,
  emulator,
  notOffered: refused,
}: DeviceStatus): string {
  if (refused) return `NOT OFFERED: ${refused}`;
  if (emulator)
    return `${EMULATOR_STATES[emulator]}${screen ? `; ${screen}` : ""}`;
  if (problem) return `NOT REACHABLE: ${problem}`;
  return screen ? `reachable; ${screen}` : "reachable";
}

function describeKept(kept: DeviceStatus["kept"], now: number): string[] {
  if (kept === "unknown")
    return ["  Kept builds: unknown until the next hold of this phone."];
  if (!kept) return [];
  if (kept.builds.length === 0)
    return [
      `  No kept build in the vault that was open, as of ${describeHoldTime(kept.lastReadAt)}.`,
    ];
  return kept.builds.map((build) => `  ${describeKeptBuild(build, now)}.`);
}

interface ClassWait {
  ticket: QueueTicket;
  places: string[];
}

function waitsInSeveralQueues(
  statuses: readonly DeviceStatus[],
): ReadonlyMap<string, ClassWait> {
  const waits = new Map<string, ClassWait>();
  for (const { name, slot } of statuses)
    for (const [index, { atMemoryGate, ...ticket }] of slot.waiters.entries()) {
      const place = `${name} (position ${index + 1} of ${slot.waiters.length}${atMemoryGate ? ", at the Memory Gate" : ""})`;
      const known = waits.get(ticket.token);
      if (known) known.places.push(place);
      else waits.set(ticket.token, { ticket, places: [place] });
    }
  return new Map([...waits].filter(([, { places }]) => places.length > 1));
}

export function describeDevices(
  statuses: readonly DeviceStatus[],
  now: number,
): string {
  if (statuses.length === 0) return "No phone or emulator is connected.";
  const several = waitsInSeveralQueues(statuses);
  return [
    ...statuses.map((status) => {
      const { holders, waiters } = status.slot;
      const own = waiters.flatMap((ticket, index) =>
        several.has(ticket.token)
          ? []
          : `  ${index + 1}. ${describeWaiter(ticket)}`,
      );
      return [
        `${label(status)}: ${describeLink(status)}.`,
        holders.length > 0
          ? holders
              .map(
                (holder) =>
                  `  In use: ${describeHolder(holder, now)}${holder.alive ? "" : " (process gone)"}`,
              )
              .join("\n")
          : "  Free.",
        ...(own.length > 0 ? ["  Device Queue:", ...own] : []),
        ...describeKept(status.kept, now),
      ].join("\n");
    }),
    ...(several.size > 0
      ? [
          "Waiting for the first free device of several:",
          ...[...several.values()].map(
            ({ ticket, places }) =>
              `  ${places.join(" or ")}: ${describeWaiter(ticket)}`,
          ),
        ]
      : []),
  ].join("\n");
}

export async function evictDeviceSlot(
  target: string,
  dir = deviceStateDir(),
): Promise<SlotOwner> {
  for (const serial of await usedSerials(dir)) {
    const admission = deviceAdmission({ serial, name: serial }, dir);
    const { holders } = await readDesktopSlotStatus({ admission });
    if (
      holders.some(
        ({ token, pid }) => token === target || String(pid) === target,
      )
    ) {
      return await evictDesktopSlot({
        target,
        admission,
        ...(serial === SERIAL
          ? { beforeFree: ({ pid }) => stopEmulatorsOf(pid) }
          : {}),
      });
    }
  }
  throw new Error(`Device Slot: ${target} names no holder.`);
}

export async function repairIphones({
  host = DEVICE_HOST,
  dir = deviceStateDir(),
}: { host?: DeviceHost; dir?: string } = {}): Promise<{
  iphones: Device[];
  held: string[];
}> {
  const before = await readDeviceStatus({ host, dir });
  const offered = new Set(
    before.flatMap(({ serial, notOffered: refused }) =>
      refused ? [] : serial,
    ),
  );
  const now = SLOT_HOST.now();
  const held = new Map<string, string>();
  const free: Device[] = [];
  for (const { device, slot } of before) {
    if (!device || !canReattach(device) || !offered.has(device.serial))
      continue;
    const holder = slot.holders.find(({ alive }) => alive);
    if (holder) {
      held.set(
        device.serial,
        `${label(device)}: usbmuxd dropped its link, and ${describeHolder(holder, now)} holds it. Repair leaves it alone, because a re-enumeration ends each open session to the phone. The holder attaches it again with pnpm device-slot run --device ${device.serial}`,
      );
    } else free.push(device);
  }
  const devices =
    free.length > 0
      ? await readDropTimes(await reattachIphones(free, host), host)
      : before.flatMap(({ device }) => device ?? []);
  return {
    iphones: devices.filter(
      ({ platform, serial }) =>
        platform === "ios" && offered.has(serial) && !held.has(serial),
    ),
    held: [...held.values()],
  };
}

export async function repairAdb({
  host = DEVICE_HOST,
  dir = deviceStateDir(),
}: { host?: DeviceHost; dir?: string } = {}): Promise<Device[]> {
  const before = await readDeviceStatus({ host, dir });
  const lost = before.filter(
    ({ device, notOffered: refused }) =>
      !refused &&
      device?.platform === "android" &&
      linkProblem(device) !== undefined,
  );
  if (lost.length === 0) return before.flatMap(({ device }) => device ?? []);
  const held = before.filter(
    ({ serial, device, slot }) =>
      serial !== SIMULATOR &&
      device?.platform !== "ios" &&
      slot.holders.some(({ alive }) => alive),
  );
  if (held.length > 0) {
    throw new DesktopSlotBlockedError(
      `Device Slot: a restart of adb would break the work on ${held.map(label).join(", ")}. Run repair again when pnpm device-slot status shows them free.`,
    );
  }
  const expected = before
    .filter(({ device }) => device?.platform === "android")
    .map(({ serial }) => serial);
  const forwards = (await host.run("adb", ["forward", "--list"]))
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .filter((parts) => parts.length === 3);
  await host.run("adb", ["kill-server"]);
  await host.run("adb", ["start-server"]);
  let devices = await readDevices(host);
  const missing = () =>
    expected.some(
      (serial) =>
        devices.find((device) => device.serial === serial)?.link === undefined,
    );
  for (let waited = 0; missing() && waited < REDISCOVERY_MS; waited += 1000) {
    await host.sleep(1000);
    devices = await readDevices(host);
  }
  for (const [serial, local, remote] of forwards) {
    if (
      devices.some((each) => each.serial === serial && each.link === "device")
    )
      await host.run("adb", ["-s", serial!, "forward", local!, remote!]);
  }
  return devices;
}

function listUsbmux(): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(USBMUXD);
    const header = Buffer.alloc(16);
    for (const [index, value] of [
      16 + Buffer.byteLength(USBMUX_LIST),
      1,
      8,
      1,
    ].entries()) {
      header.writeUInt32LE(value, index * 4);
    }
    let answer = Buffer.alloc(0);
    socket.on("connect", () => {
      socket.write(Buffer.concat([header, Buffer.from(USBMUX_LIST)]));
    });
    socket.on("data", (chunk: Buffer) => {
      answer = Buffer.concat([answer, chunk]);
      if (answer.length < 16 || answer.length < answer.readUInt32LE(0)) return;
      socket.destroy();
      resolve(answer.subarray(16).toString());
    });
    socket.on("error", reject);
  });
}
