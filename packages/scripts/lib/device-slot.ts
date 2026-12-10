import type {
  Admission,
  DesktopSlot,
  DesktopSlotOptions,
  DesktopSlotStatus,
  SlotOwner,
} from "#desktop-slot";
import { execFile } from "node:child_process";
import { readdir } from "node:fs/promises";
import { connect } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

import { regex } from "@zotlit/config/regex";

import {
  acquireDesktopSlot,
  describeHolder,
  describeWaiters,
  DesktopSlotBlockedError,
  evictDesktopSlot,
  readDesktopSlotStatus,
  SLOT_HOST,
} from "#desktop-slot";

export const DEVICE_SLOT_ENV = "ZOTLIT_DEVICE_SLOT";
export const DEVICE_DIR_ENV = "ZOTLIT_DEVICE_DIR";
export const EXIT_DEVICE_UNREACHABLE = 69;
export const MEASURE_SILENCE_MS = 15 * 60_000;

const APPLE = "1452";
const GOOGLE = "6353";
const REDISCOVERY_MS = 15_000;
const USBMUXD = "/var/run/usbmuxd";
const USBMUX_LIST = `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>MessageType</key><string>ListDevices</string><key>ClientVersionString</key><string>device-slot</string><key>ProgName</key><string>device-slot</string></dict></plist>`;

export interface Device {
  serial: string;
  platform: "android" | "ios";
  name: string;
  link?: string;
}

export interface DeviceHost {
  run: (command: string, args: readonly string[]) => Promise<string>;
  usbmux: () => Promise<string>;
  sleep: (ms: number) => Promise<void>;
}

export const DEVICE_HOST: DeviceHost = {
  run: async (command, args) =>
    (await promisify(execFile)(command, args, { maxBuffer: 1 << 26 })).stdout,
  usbmux: listUsbmux,
  sleep: (ms) => delay(ms),
};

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
    slotName: `Device Slot of ${name}`,
    queueName: "Device Queue",
  };
}

const USB_NAME = regex('"USB Product Name" = "(?<name>[^"]*)"');
const USB_SERIAL = regex('"USB Serial Number" = "(?<serial>[^"]*)"');
const USB_VENDOR = regex('"idVendor" = (?<vendor>\\d+)');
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
      if (!name || !serial) return [];
      if (vendor === GOOGLE) return [{ serial, platform: "android", name }];
      if (vendor === APPLE && /^i(?:Phone|Pad)/.test(name)) {
        return [{ serial: udidOf(serial), platform: "ios", name }];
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
      serial,
      platform: "android",
      name: devices.get(serial)?.name ?? name,
      link: state,
    });
  }
  for (const serial of mux) {
    const name = devices.get(serial)?.name ?? "iPhone";
    devices.set(serial, {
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
    return "the cable is in, but usbmuxd does not list the phone. The owner unlocks it, connects the cable again, and gives it to the Mac if a virtual machine app asks";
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
  const wanted = query.toLowerCase();
  const exact = devices.filter(({ serial }) => serial === query);
  const found =
    exact.length > 0
      ? exact
      : devices.filter(({ name }) => name.toLowerCase().includes(wanted));
  const [device] = found;
  if (!device || found.length > 1) {
    const listed = (device ? found : devices).map(label).join(", ");
    throw new DeviceUnreachableError(
      device
        ? `"${query}" names ${found.length} devices; give one serial: ${listed}.`
        : `"${query}" is not connected to this Mac. Connected: ${listed || "no device"}.`,
    );
  }
  const problem = linkProblem(device);
  if (problem) {
    throw new DeviceUnreachableError(
      `${label(device)} is not reachable: ${problem}. No other session causes this.`,
    );
  }
  return device;
}

function label({ name, serial }: Pick<Device, "name" | "serial">): string {
  return `${name} (${serial})`;
}

async function holderPlace(): Promise<string> {
  const worktree = await SLOT_HOST.worktree();
  const session = process.env.CLAUDE_CODE_SESSION_ID;
  return session ? `${worktree} (session ${session.slice(0, 8)})` : worktree;
}

export async function acquireDeviceSlot(
  query: string,
  options: DesktopSlotOptions,
): Promise<DesktopSlot> {
  const device = findDevice(await readDevices(), query);
  const slot = await acquireDesktopSlot({
    ...options,
    admission: deviceAdmission(device),
    worktree: await holderPlace(),
  });
  if (device.platform === "android") process.env.ANDROID_SERIAL = device.serial;
  console.error(
    `Device Slot: ${label(device)} is yours. A call outside this command needs the prefix ${DEVICE_SLOT_ENV}=${slot.owner.token}.`,
  );
  return slot;
}

export interface DeviceStatus {
  serial: string;
  name: string;
  device?: Device;
  problem?: string;
  screen?: string;
  slot: DesktopSlotStatus;
}

async function usedSerials(dir: string): Promise<string[]> {
  return await readdir(dir).catch(() => []);
}

export async function readDeviceStatus({
  host = DEVICE_HOST,
  dir = deviceStateDir(),
}: { host?: DeviceHost; dir?: string } = {}): Promise<DeviceStatus[]> {
  const devices = await readDevices(host);
  const known = new Set(devices.map(({ serial }) => serial));
  const connected = devices.map(async (device) => {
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
    ...(await Promise.all(gone)).filter(
      ({ slot }) => slot.holders.length > 0 || slot.waiters.length > 0,
    ),
  ];
}

async function androidScreen(
  serial: string,
  host: DeviceHost,
): Promise<string> {
  const text = await host.run("adb", [
    "-s",
    serial,
    "shell",
    "dumpsys power | grep mWakefulness=; dumpsys activity activities | grep topResumedActivity; true",
  ]);
  if (!text.includes("mWakefulness=Awake")) return "the screen is off";
  return text.includes("md.obsidian/")
    ? "Obsidian is in front"
    : "Obsidian is not in front";
}

export function describeDevices(
  statuses: readonly DeviceStatus[],
  now: number,
): string {
  if (statuses.length === 0) return "No phone or emulator is connected.";
  return statuses
    .map((status) => {
      const { holders, waiters } = status.slot;
      return [
        `${label(status)}: ${status.problem ? `NOT REACHABLE: ${status.problem}.` : `reachable${status.screen ? `; ${status.screen}` : ""}.`}`,
        holders.length > 0
          ? holders
              .map(
                (holder) =>
                  `  In use: ${describeHolder(holder, now)}${holder.alive ? "" : " (process gone)"}`,
              )
              .join("\n")
          : "  Free.",
        ...(waiters.length > 0
          ? [`  Device Queue:\n${describeWaiters(waiters)}`]
          : []),
      ].join("\n");
    })
    .join("\n");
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
      return await evictDesktopSlot({ target, admission });
    }
  }
  throw new Error(`Device Slot: ${target} names no holder.`);
}

/** Every Android device shares the one adb server, so a restart needs all of them free. */
export async function repairAdb({
  host = DEVICE_HOST,
  dir = deviceStateDir(),
}: { host?: DeviceHost; dir?: string } = {}): Promise<Device[]> {
  const before = await readDeviceStatus({ host, dir });
  const held = before.filter(
    ({ device, slot }) =>
      device?.platform !== "ios" && slot.holders.some(({ alive }) => alive),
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
