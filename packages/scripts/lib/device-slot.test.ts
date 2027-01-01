import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { constants, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createContext, runInContext } from "node:vm";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { DESKTOP_DIR_ENV } from "@zotlit/config/memory-gate";
import {
  emulatorRecords,
  processStartMs,
  recordEmulator,
} from "@zotlit/config/memory-host";

import { androidScreenDump } from "./__fixtures__/android-screen-dump.ts";
import { git, makeGitRepos } from "./__fixtures__/git-repos.ts";
import { AVD } from "./android-emulator.ts";
import type { SlotOwner } from "./desktop-slot.ts";
import {
  acquireDesktopSlot,
  DesktopSlotBlockedError,
  readDesktopSlotStatus,
  SLOT_HOST,
} from "./desktop-slot.ts";
import type { HoldLine } from "./device-history.ts";
import { HISTORY_FILE, readHistory, reportHistory } from "./device-history.ts";
import type { Device, DeviceHost, Offer } from "./device-slot.ts";
import {
  acquireDeviceSlot,
  acquireEmulatorSlot,
  describeDevices,
  DEVICE_DIR_ENV,
  DEVICE_SLOT_ENV,
  DEVICE_HOST,
  deviceAdmission,
  DeviceUnreachableError,
  MANUAL_HOLD_CAP_MS,
  emulatorAdmission,
  emulatorState,
  endDeviceHold,
  holdDevice,
  evictDeviceSlot,
  findDevice,
  offeredDevice,
  readDevices,
  readDeviceStatus,
  reattachIphones,
  repairAdb,
  repairIphones,
  TEST_DEVICES_ENV,
  testDevicesFile,
} from "./device-slot.ts";
import { recordKeptBuilds } from "./kept-builds.ts";
import { OBSIDIAN } from "./system-zones.ts";

const SLOW_NOTICE = join(import.meta.dirname, "__fixtures__/slow-notice.ts");
const PIXEL = "PIXEL0SERIAL00";
const IPHONE = "00001111-0000AAAABBBBCCCC";
const EMULATOR = "emulator-5554";
const SLOT_EMULATOR = "emulator-5570";
const OWNERS_PHONE = "OWNERS0PHONE00";
const OFFER: Offer = new Map([
  [PIXEL, "Pixel 7a"],
  [IPHONE, "iPhone"],
  [EMULATOR, "Android emulator"],
  ["emulator-5560", "Android emulator"],
]);
const PIXEL_PORT = 34668544;
const IPHONE_PORT = 34865152;

const IOREG = `+-o USB2.0 Hub@02100000  <class IOUSBHostDevice, id 0x10015921d, registered>
      "USB Serial Number" = "0000000000000000"
      "USB Product Name" = "USB2.0 Hub"
      "idVendor" = 1452
+-o Pixel 7a@02110000  <class IOUSBHostDevice, id 0x10015928a, registered>
      "USB Serial Number" = "${PIXEL}"
      "USB Product Name" = "Pixel 7a"
      "idVendor" = 6353
      "locationID" = ${PIXEL_PORT}
+-o iPhone@02140000  <class IOUSBHostDevice, id 0x10015924e, registered>
      "USB Serial Number" = "000011110000AAAABBBBCCCC"
      "USB Product Name" = "iPhone"
      "idVendor" = 1452
      "locationID" = ${IPHONE_PORT}
`;

const USBMUXD_LOG = `Timestamp               Ty Process[PID:TID]
2026-12-12 01:11:57.569 I  usbmuxd[68574:292461d] [com.apple.usbmux:daemon] MuxReceivedUSBData device disconnected: 1-${IPHONE}@0x2140000
`;

const muxEntry = (serial: string, connection: string) =>
  `<dict><key>DeviceID</key><integer>2</integer><key>Properties</key><dict>
<key>ConnectionType</key>
<string>${connection}</string>
<key>SerialNumber</key>
<string>${serial}</string>
</dict></dict>`;

interface FakeMac extends DeviceHost {
  calls: string[];
  forwards: string[];
}

function fakeMac({
  adb = {},
  mux = "",
  forwards = [],
  afterRestart = adb,
  rediscoveryMs = 0,
  locked = false,
  afterReplug = mux,
  offer = OFFER,
  repo = ".",
  closed,
}: {
  adb?: Record<string, string>;
  mux?: string;
  forwards?: string[];
  afterRestart?: Record<string, string>;
  rediscoveryMs?: number;
  locked?: boolean;
  afterReplug?: string;
  offer?: Offer;
  repo?: string;
  closed?: string;
} = {}): FakeMac {
  let listed = adb;
  let muxed = mux;
  let sinceRestart = 0;
  const mac: FakeMac = {
    calls: [],
    forwards: [...forwards],
    offered: () => Promise.resolve(offer),
    handOver: (phase, { token }) => {
      mac.calls.push(`handover ${phase} ${token}`);
      return Promise.resolve();
    },
    usbmux: () => Promise.resolve(muxed),
    reenumerate: (location) => {
      mac.calls.push(`reenumerate ${location}`);
      muxed = afterReplug;
      return Promise.resolve();
    },
    sleep: (ms) => {
      sinceRestart += ms;
      if (mac.calls.includes("start-server") && sinceRestart >= rediscoveryMs)
        listed = afterRestart;
      return Promise.resolve();
    },
    run: (command, args) => {
      if (command === "ioreg") return Promise.resolve(IOREG);
      if (command === "git")
        return DEVICE_HOST.run("git", ["-C", repo, ...args.slice(2)]);
      if (command === "/usr/bin/log") return Promise.resolve(USBMUXD_LOG);
      const call = args.join(" ");
      mac.calls.push(call);
      if (call === "devices -l") {
        return Promise.resolve(
          `List of devices attached\n${Object.entries(listed)
            .map(
              ([serial, state]) =>
                `${serial}         ${state} usb:1X product:lynx model:Pixel_7a device:lynx transport_id:3`,
            )
            .join("\n")}\n\n`,
        );
      }
      if (call === "forward --list")
        return Promise.resolve(`${mac.forwards.join("\n")}\n\n`);
      if (call === "kill-server") {
        listed = {};
        mac.forwards = [];
      }
      if (call === "start-server" && rediscoveryMs === 0) listed = afterRestart;
      if (args[0] === "-s" && args[2] === "forward")
        mac.forwards.push([args[1], ...args.slice(3)].join(" "));
      if (args[2] === "shell") {
        if (args[1] === closed)
          return DEVICE_HOST.run(process.execPath, [
            "-e",
            "console.error('error: closed'); process.exit(1)",
          ]);
        if (!locked) {
          return Promise.resolve(
            "  mWakefulness=Awake\n    topResumedActivity=ActivityRecord{1 u0 md.obsidian/.MainActivity t1}\n",
          );
        }
        return call.endsWith("; true")
          ? Promise.resolve("  mWakefulness=Asleep\n")
          : Promise.reject(new Error("grep found no line: exit 1"));
      }
      return Promise.resolve("");
    },
  };
  return mac;
}

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "device-slot-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function hold(dir: string, serial: string, name: string) {
  return acquireDesktopSlot({
    admission: deviceAdmission({ serial, name }, dir),
    command: "the reader check",
    worktree: "/reader",
    manual: true,
    signals: false,
    host: { ...SLOT_HOST, env: {} },
  });
}

function refusal(act: () => unknown): DeviceUnreachableError {
  try {
    act();
  } catch (error) {
    if (error instanceof DeviceUnreachableError) return error;
    throw error;
  }
  throw new Error("the device was found");
}

describe("the devices of the Mac", () => {
  it("joins what USB, adb and usbmuxd say of one device", async () => {
    const devices = await readDevices(
      fakeMac({
        adb: { [PIXEL]: "device", [EMULATOR]: "device" },
        mux: muxEntry(IPHONE, "USB"),
      }),
    );
    expect(devices).toEqual<Device[]>([
      {
        serial: PIXEL,
        platform: "android",
        name: "Pixel 7a",
        link: "device",
        location: PIXEL_PORT,
      },
      {
        serial: IPHONE,
        platform: "ios",
        name: "iPhone",
        link: "device",
        location: IPHONE_PORT,
      },
      {
        serial: EMULATOR,
        platform: "android",
        name: "Android emulator",
        link: "device",
      },
    ]);
  });

  it("finds a reachable device by a part of its name or by its serial", async () => {
    const devices = await readDevices(
      fakeMac({ adb: { [PIXEL]: "device", [EMULATOR]: "device" } }),
    );
    expect(findDevice(devices, "pixel").serial).toBe(PIXEL);
    expect(findDevice(devices, EMULATOR).serial).toBe(EMULATOR);
  });

  it.each<{
    name: string;
    query: string;
    mac: Parameters<typeof fakeMac>[0];
    why: string;
  }>([
    {
      name: "the owner has not allowed USB debugging",
      query: "pixel",
      mac: { adb: { [PIXEL]: "unauthorized" } },
      why: "Allow USB debugging?",
    },
    {
      name: "usbmuxd dropped the iPhone on the cable",
      query: "iphone",
      mac: {},
      why: "its USB device is on the Mac, but usbmuxd dropped its link. Run pnpm device-slot repair",
    },
    {
      name: "usbmuxd sees the iPhone on Wi-Fi only",
      query: "iphone",
      mac: { mux: muxEntry(IPHONE, "Network") },
      why: "usbmuxd dropped its link",
    },
    {
      name: "the name fits two devices",
      query: "emulator",
      mac: { adb: { [EMULATOR]: "device", "emulator-5560": "device" } },
      why: "names 2 devices",
    },
  ])(
    "says why a device is out of reach: $name",
    async ({ query, mac, why }) => {
      const devices = await readDevices(fakeMac(mac));
      expect(refusal(() => findDevice(devices, query)).message).toContain(why);
    },
  );
});

describe("the phones that their owner offers for tests", () => {
  const offer: Offer = new Map([[PIXEL, "Pixel 7a (test)"]]);
  const twoPixels = {
    adb: { [PIXEL]: "device", [OWNERS_PHONE]: "device" },
    offer,
  };

  it("finds the offered phone by a name that two phones on the cable have", async () => {
    const devices = await readDevices(fakeMac(twoPixels));
    expect(refusal(() => findDevice(devices, "pixel")).message).toContain(
      "names 2 devices",
    );
    expect(offeredDevice(devices, "pixel", offer)).toMatchObject({
      serial: PIXEL,
      name: "Pixel 7a (test)",
    });
  });

  it("refuses a phone that its owner did not offer, also by its serial, and takes no slot", async () => {
    const dir = await tempDir();
    await expect(
      acquireDeviceSlot(
        OWNERS_PHONE,
        { manual: true, command: "by serial", signals: false },
        { host: fakeMac(twoPixels), dir },
      ),
    ).rejects.toThrow(
      `Pixel 7a (${OWNERS_PHONE}): its owner did not offer it for tests. The Device Slot holds only a phone that ${testDevicesFile()} lists`,
    );
    expect(existsSync(join(dir, OWNERS_PHONE))).toBe(false);
    const devices = await readDevices(fakeMac(twoPixels));
    expect(
      refusal(() => offeredDevice(devices, "pixel", undefined)).message,
    ).toContain("its owner offered no phone for tests");
  });

  it("shows a phone that its owner did not offer and reads nothing from it", async () => {
    const mac = fakeMac(twoPixels);
    const status = await readDeviceStatus({ dir: await tempDir(), host: mac });
    expect(describeDevices(status, SLOT_HOST.now())).toContain(
      `Pixel 7a (${OWNERS_PHONE}): NOT OFFERED: its owner did not offer it for tests.`,
    );
    expect(
      mac.calls.filter((call) => call.startsWith(`-s ${OWNERS_PHONE}`)),
    ).toEqual([]);
  });

  it("reads the list from the file that ZOTLIT_TEST_DEVICES names", async () => {
    const path = join(await tempDir(), "test-devices.json");
    vi.stubEnv(TEST_DEVICES_ENV, path);
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    expect(await DEVICE_HOST.offered()).toBeUndefined();
    await writeFile(path, JSON.stringify({ [PIXEL]: "Pixel 7a (test)" }));
    expect(await DEVICE_HOST.offered()).toEqual(offer);
    await writeFile(path, JSON.stringify([PIXEL]));
    await expect(DEVICE_HOST.offered()).rejects.toThrow(
      `${path} must be a JSON object of serial to name`,
    );
    await writeFile(path, `{ "${PIXEL}": "Pixel 7a", }`);
    await expect(DEVICE_HOST.offered()).rejects.toThrow(
      `${path} must be a JSON object of serial to name, such as {"<serial>": "Pixel 7a"}; it is not JSON: `,
    );
  });
});

describe("the status", () => {
  it("tells a device in use from one that is out of reach", async () => {
    const dir = await tempDir();
    using _hold = await hold(dir, PIXEL, "Pixel 7a");
    const status = await readDeviceStatus({
      dir,
      host: fakeMac({ adb: { [PIXEL]: "device", [EMULATOR]: "device" } }),
    });
    const [pixel, pixelUse, , iphone, iphoneUse, , emulator, emulatorUse] =
      describeDevices(status, SLOT_HOST.now()).split("\n");
    expect(pixel).toBe(`Pixel 7a (${PIXEL}): reachable; Obsidian is in front.`);
    expect(pixelUse).toContain(
      `In use: pid ${process.pid} (the reader check) in /reader`,
    );
    expect(iphone).toContain(`iPhone (${IPHONE}): NOT REACHABLE: `);
    expect(iphoneUse).toBe("  Free.");
    expect(emulator).toContain(`(${EMULATOR}): reachable`);
    expect(emulatorUse).toBe("  Free.");
  });

  it("shows each device when adb closes the shell of one", async () => {
    const dir = await tempDir();
    using _hold = await hold(dir, SLOT_EMULATOR, "Android emulator");
    const status = await readDeviceStatus({
      dir,
      host: fakeMac({
        adb: { [PIXEL]: "device", [SLOT_EMULATOR]: "device" },
        closed: SLOT_EMULATOR,
      }),
    });
    const shown = describeDevices(status, SLOT_HOST.now());
    expect(shown).toContain(
      `Pixel 7a (${PIXEL}): reachable; Obsidian is in front.`,
    );
    expect(shown).toContain(
      `Android emulator (${SLOT_EMULATOR}): running for the holder of the Emulator Slot; adb could not read the screen: error: closed.\n  In use: pid ${process.pid} (the reader check)`,
    );
  });

  it("shows the iOS simulator only while a session holds or awaits it", async () => {
    const dir = await tempDir();
    const shown = async () =>
      describeDevices(
        await readDeviceStatus({ dir, host: fakeMac() }),
        SLOT_HOST.now(),
      );
    expect(await shown()).not.toContain("iOS simulator");
    using _hold = await hold(dir, "ios-simulator", "iOS simulator");
    expect(await shown()).toContain(
      `iOS simulator (ios-simulator): reachable; it runs for the holder of the Simulator Slot.\n  In use: pid ${process.pid} (the reader check) in /reader`,
    );
  });

  it("gives the time at which usbmuxd dropped the iPhone", async () => {
    const status = await readDeviceStatus({
      dir: await tempDir(),
      host: fakeMac(),
    });
    expect(describeDevices(status, SLOT_HOST.now())).toContain(
      `iPhone (${IPHONE}): NOT REACHABLE: its USB device is on the Mac, but usbmuxd dropped its link at 2026-12-12 01:11:57 (Mac time).`,
    );
  });
});

describe("the kept builds in the status", () => {
  async function phoneWithBuilds() {
    const repos = await makeGitRepos();
    onTestFinished(() => repos.dispose());
    const repo = await repos.clone("zotlit-repo");
    const seed = await git(repo, "rev-parse", "HEAD");
    for (const text of ["1", "2", "3"])
      await repos.commit(repo, "main.ts", { text });
    const next = await git(repo, "rev-parse", "HEAD");
    await git(repo, "push", "-q", "origin", "HEAD:next");
    const other = await repos.commit(repo, "main.ts", { text: "a trial" });

    const dir = await tempDir();
    await mkdir(join(dir, PIXEL));
    const kept = (sha?: string, dirty = false) => ({
      by: "/reader",
      reason: "the trial of the owner",
      at: "2026-12-23T09:00:00.000Z",
      ...(sha ? { commit: { sha, dirty } } : {}),
    });
    const slotDir = join(dir, PIXEL);
    await recordKeptBuilds(slotDir, {
      vault: "ReaderFloor",
      builds: [
        { vault: "ReaderFloor", id: "at-next", kept: kept(next) },
        { vault: "ReaderFloor", id: "behind", kept: kept(seed, true) },
        { vault: "ReaderFloor", id: "elsewhere", kept: kept(other) },
        { vault: "ReaderFloor", id: "no-commit", kept: kept() },
      ],
      readAt: "2026-12-24T10:30:15.000Z",
    });
    const shown = async (now = SLOT_HOST.now()) =>
      describeDevices(
        await readDeviceStatus({
          dir,
          host: fakeMac({ adb: { [PIXEL]: "device" }, repo }),
        }),
        now,
      )
        .split("\n")
        .filter((line) => /^ {2}(?:No kept|Kept) build/.test(line));
    const short = (sha: string) => sha.slice(0, 9);
    return {
      slotDir,
      shown,
      seed: short(seed),
      next: short(next),
      other: short(other),
    };
  }

  it("tell how far each build is behind next", async () => {
    const { shown, seed, next, other } = await phoneWithBuilds();
    const line = (id: string, rest: string) =>
      `  Kept build, as of the hold of 2026-12-24 10:30 UTC: ${id} in ReaderFloor since 2026-12-23, ${rest}.`;
    expect(await shown()).toEqual([
      line("at-next", `commit ${next}, at next (next is ${next})`),
      line(
        "behind",
        `commit ${seed} with uncommitted changes, 3 commits behind next (next is ${next})`,
      ),
      line("elsewhere", `commit ${other}, not on next (next is ${next})`),
      line("no-commit", "commit unknown"),
      "  Kept builds: unknown until the next hold of this phone.",
    ]);
  });

  it("keep the time of their own read when a later hold reads another vault", async () => {
    const { slotDir, shown } = await phoneWithBuilds();
    await recordKeptBuilds(slotDir, {
      vault: "Other",
      builds: [],
      readAt: "2026-12-26T08:00:00.000Z",
    });
    const [atNext] = await shown();
    expect(atNext).toContain("as of the hold of 2026-12-24 10:30 UTC");
  });

  it("tell when a hold found none", async () => {
    const { slotDir, shown } = await phoneWithBuilds();
    await recordKeptBuilds(slotDir, {
      vault: "ReaderFloor",
      builds: [],
      readAt: "2026-12-26T08:00:00.000Z",
    });
    expect(await shown()).toContain(
      "  No kept build in the vault that was open, as of the hold of 2026-12-26 08:00 UTC.",
    );
  });

  it("tell when the local ref of next is older than a day", async () => {
    const { shown } = await phoneWithBuilds();
    const [atNext] = await shown(SLOT_HOST.now() + 25 * 3_600_000);
    expect(atNext).toContain("so the build can be further behind");
  });
});

describe("the Emulator Slot", () => {
  it("is not a phone: a name that only the emulator has names no device", async () => {
    const mac = fakeMac({ adb: { [SLOT_EMULATOR]: "device" } });
    await expect(
      acquireDeviceSlot(
        "android emu",
        { manual: true, command: "by name", signals: false },
        { host: mac, dir: await tempDir() },
      ),
    ).rejects.toThrow(
      new DeviceUnreachableError(
        `"android emu" is not connected to this Mac. Connected: Pixel 7a (${PIXEL}), iPhone (${IPHONE}).`,
      ),
    );
  });

  it.skipIf(process.platform === "win32")(
    "keeps the cap and the progress of a hand hold when a waiter writes its notice at the same time",
    { timeout: 30_000 },
    async () => {
      const dir = await tempDir();
      const record = join(dir, "emulator-5570/slot-0/owner.json");
      let now = SLOT_HOST.now();
      let tick = () => Promise.resolve();
      let ended = false;
      const holding = acquireEmulatorSlot(
        {
          manual: true,
          capMs: MANUAL_HOLD_CAP_MS,
          signals: false,
          command: "hand",
          worktree: "/hand",
          log: () => undefined,
          onLeaseEnd: () => {
            ended = true;
          },
          host: {
            ...SLOT_HOST,
            env: {},
            now: () => now,
            processInfo: () => Promise.resolve({}),
            every: (_ms, task) => {
              tick = task;
              return () => undefined;
            },
            memoryGate: () => ({
              try: () => Promise.resolve({ ownAdmission: true }),
              leave: () => undefined,
            }),
          },
        },
        { dir },
      );
      await expect.poll(() => existsSync(record)).toBe(true);
      const waiter = spawn(process.execPath, [SLOW_NOTICE, dir], {
        stdio: "inherit",
      });
      onTestFinished(() => void waiter.kill("SIGKILL"));
      const waited = once(waiter, "exit");
      using slot = await holding;
      await expect
        .poll(() => existsSync(join(dir, "paused")), { timeout: 10_000 })
        .toBe(true);
      slot.progress("a step of the hand hold");
      await writeFile(join(dir, "resume"), "");
      expect((await waited)[0]).toBe(0);

      const owner = JSON.parse(await readFile(record, "utf8")) as SlotOwner;
      expect(owner.notice).toBeDefined();
      expect(owner.capEndsAt).toBeDefined();
      expect(owner.progress?.what).toBe("a step of the hand hold");
      now += 31 * 60_000;
      await tick();
      expect(ended).toBe(true);
    },
  );

  it.skipIf(process.platform === "win32")(
    "stops the emulator that an evicted holder left running before it frees the slot",
    { timeout: 30_000 },
    async () => {
      const machine = await tempDir();
      vi.stubEnv(DESKTOP_DIR_ENV, machine);
      onTestFinished(() => {
        vi.unstubAllEnvs();
      });
      const dir = await tempDir();
      const qemu = join(await tempDir(), "qemu-system-aarch64");
      await symlink(process.execPath, qemu);
      const holder = spawn("sleep", ["60"]);
      const avd = `${AVD}-0123456789ab`;
      const emulator = spawn(qemu, [
        "-e",
        "process.on('SIGTERM', () => setTimeout(() => process.exit(0), 500)); setInterval(() => {}, 1000);",
        "--",
        "-avd",
        avd,
      ]);
      onTestFinished(() => {
        holder.kill("SIGKILL");
        emulator.kill("SIGKILL");
      });
      const emulatorGone = once(emulator, "exit");
      recordEmulator(machine, {
        pid: emulator.pid!,
        holder: holder.pid!,
        avd,
        startedMs: processStartMs(emulator.pid!)!,
      });
      const slot = await acquireDesktopSlot({
        admission: { ...emulatorAdmission(dir), memoryGate: false },
        command: "pnpm device-slot run --device emulator -- sleep 60",
        manual: true,
        signals: false,
        host: {
          ...SLOT_HOST,
          pid: holder.pid!,
          env: {},
          processInfo: () => Promise.resolve({}),
        },
      });

      await evictDeviceSlot(slot.owner.token, dir);
      expect(emulator.exitCode ?? emulator.signalCode).not.toBeNull();
      await emulatorGone;
      expect(emulatorRecords(machine).size).toBe(0);
      expect(
        (await readDesktopSlotStatus({ admission: emulatorAdmission(dir) }))
          .holders,
      ).toEqual([]);
    },
  );

  it("is the reserved serial, with no adb list, and passes the Memory Gate of the machine", async () => {
    const serial = process.env.ANDROID_SERIAL;
    onTestFinished(() => {
      if (serial === undefined) delete process.env.ANDROID_SERIAL;
      else process.env.ANDROID_SERIAL = serial;
    });
    const machine = await tempDir();
    vi.stubEnv(DESKTOP_DIR_ENV, machine);
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const dirs: string[] = [];
    const mac = fakeMac({ adb: { "emulator-5580": "device" } });
    const dir = await tempDir();
    using slot = await acquireDeviceSlot(
      "emulator",
      {
        manual: true,
        command: "the emulator check",
        signals: false,
        host: {
          ...SLOT_HOST,
          env: {},
          memoryGate: ({ dir: gate }) => {
            dirs.push(gate);
            return {
              try: () => Promise.resolve({ ownAdmission: true }),
              leave: () => undefined,
            };
          },
        },
      },
      { host: mac, dir },
    );
    expect(mac.calls).toEqual([]);
    expect(slot.dir).toBe(join(dir, SLOT_EMULATOR));
    expect(process.env.ANDROID_SERIAL).toBe(SLOT_EMULATOR);
    expect(dirs).toEqual([machine]);
  });

  it.each([
    { link: "offline", held: true, state: "booting" },
    { link: "device", held: false, state: "unheld" },
  ] as const)(
    "is $state with adb link $link and held $held",
    ({ link, held, state }) => {
      expect(emulatorState(link, held)).toBe(state);
    },
  );

  it("shows a held emulator before its boot as booting, not as out of reach", async () => {
    const dir = await tempDir();
    const idle = await readDeviceStatus({ dir, host: fakeMac() });
    expect(describeDevices(idle, SLOT_HOST.now())).toContain(
      `Android emulator (${SLOT_EMULATOR}): idle: it runs only while a holder has the Emulator Slot`,
    );
    using _hold = await acquireDesktopSlot({
      admission: { ...emulatorAdmission(dir), memoryGate: false },
      command: "pnpm e2e:mobile",
      worktree: "/mobile",
      silenceMs: 60_000,
      signals: false,
      host: { ...SLOT_HOST, env: {} },
    });
    const booting = describeDevices(
      await readDeviceStatus({ dir, host: fakeMac() }),
      SLOT_HOST.now(),
    );
    expect(booting).toContain(
      `Android emulator (${SLOT_EMULATOR}): booting for the holder of the Emulator Slot.\n  In use: pid ${process.pid} (pnpm e2e:mobile)`,
    );
    expect(booting).not.toContain(`(${SLOT_EMULATOR}): NOT REACHABLE`);
  });
});

describe("the iPhone that usbmuxd dropped", () => {
  it("comes back when its USB device is re-enumerated", async () => {
    const mac = fakeMac({ afterReplug: muxEntry(IPHONE, "USB") });
    const devices = await reattachIphones(await readDevices(mac), mac);
    expect(findDevice(devices, "iphone").link).toBe("device");
    expect(mac.calls).toContain(`reenumerate ${IPHONE_PORT}`);
  });

  it("stays out of reach when usbmuxd does not take it back", async () => {
    const mac = fakeMac();
    const devices = await reattachIphones(await readDevices(mac), mac);
    expect(refusal(() => findDevice(devices, "iphone")).message).toContain(
      "usbmuxd dropped its link",
    );
  });

  it("is left alone while usbmuxd lists it", async () => {
    const mac = fakeMac({ mux: muxEntry(IPHONE, "USB") });
    await reattachIphones(await readDevices(mac), mac);
    expect(mac.calls).not.toContain(`reenumerate ${IPHONE_PORT}`);
  });

  const REATTACHED = muxEntry(IPHONE, "USB");
  const run = (env: Record<string, string> = {}) =>
    ({
      manual: true,
      insideOwnHold: true,
      command: "the reader check",
      signals: false,
      host: { ...SLOT_HOST, env },
    }) as const;

  it("is left alone by a run for the Pixel", async () => {
    const serial = process.env.ANDROID_SERIAL;
    onTestFinished(() => {
      if (serial === undefined) delete process.env.ANDROID_SERIAL;
      else process.env.ANDROID_SERIAL = serial;
    });
    const mac = fakeMac({
      adb: { [PIXEL]: "device" },
      afterReplug: REATTACHED,
    });
    using _slot = await acquireDeviceSlot("pixel", run(), {
      host: mac,
      dir: await tempDir(),
    });
    expect(mac.calls).not.toContain(`reenumerate ${IPHONE_PORT}`);
  });

  it("is re-enumerated by a waiter only once the waiter holds it", async () => {
    vi.stubEnv("PYMOBILEDEVICE3_UDID", undefined);
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const dir = await tempDir();
    const held = await hold(dir, IPHONE, "iPhone");
    const mac = fakeMac({ afterReplug: REATTACHED });
    const waiter = acquireDeviceSlot(
      "iphone",
      { ...run(), pollMs: 10 },
      { host: mac, dir },
    );
    await expect
      .poll(
        async () =>
          (
            await readDesktopSlotStatus({
              admission: deviceAdmission(
                { serial: IPHONE, name: "iPhone" },
                dir,
              ),
            })
          ).waiters.length,
      )
      .toBe(1);
    expect(mac.calls).not.toContain(`reenumerate ${IPHONE_PORT}`);
    held.release();
    using _slot = await waiter;
    expect(mac.calls).toContain(`reenumerate ${IPHONE_PORT}`);
    expect(process.env.PYMOBILEDEVICE3_UDID).toBe(IPHONE);
  });

  it("is re-enumerated by a run inside its holder's own hold", async () => {
    const dir = await tempDir();
    using held = await hold(dir, IPHONE, "iPhone");
    const mac = fakeMac({ afterReplug: REATTACHED });
    using _slot = await acquireDeviceSlot(
      "iphone",
      run({ [DEVICE_SLOT_ENV]: held.owner.token }),
      { host: mac, dir },
    );
    expect(mac.calls).toContain(`reenumerate ${IPHONE_PORT}`);
  });

  it("is left alone by repair while a session holds it, and repair names the holder", async () => {
    const dir = await tempDir();
    using _hold = await hold(dir, IPHONE, "iPhone");
    const mac = fakeMac({ afterReplug: REATTACHED });
    const { held } = await repairIphones({ host: mac, dir });
    expect(mac.calls).not.toContain(`reenumerate ${IPHONE_PORT}`);
    expect(held.join("\n")).toContain(`pid ${process.pid} (the reader check)`);
  });

  it("is re-enumerated by repair while no session holds it", async () => {
    const mac = fakeMac({ afterReplug: REATTACHED });
    const { iphones, held } = await repairIphones({
      host: mac,
      dir: await tempDir(),
    });
    expect(held).toEqual([]);
    expect(findDevice(iphones, "iphone").link).toBe("device");
  });
});

describe("the Device Queue", () => {
  it("lets a hold end by itself before the next run takes the phone, and gives it no notice", async () => {
    vi.stubEnv("ANDROID_SERIAL", undefined);
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const dir = await tempDir();
    const first = await hold(dir, PIXEL, "Pixel 7a");
    const seen: (SlotOwner | undefined)[] = [];
    const next = await acquireDeviceSlot(
      "pixel",
      {
        manual: true,
        command: "next",
        signals: false,
        log: () => undefined,
        host: { ...SLOT_HOST, env: {} },
        pollMs: 10,
        whileWaiting: async () => {
          const { holders } = await readDesktopSlotStatus({
            admission: deviceAdmission(
              { serial: PIXEL, name: "Pixel 7a" },
              dir,
            ),
          });
          seen.push(holders[0]);
          first.release();
        },
      },
      { host: fakeMac({ adb: { [PIXEL]: "device" } }), dir },
    );
    next.release();
    expect(seen).toEqual([
      { ...first.owner, alive: true, kind: "manual", overdue: false },
    ]);
  });
});

describe("a run for any device of a platform", () => {
  const PATIENT = { timeout: 4000 };
  const IPAD = "00002222-0000AAAABBBBCCCC";
  const offer: Offer = new Map([
    [PIXEL, "Pixel 7a"],
    [IPHONE, "iPhone SE"],
    [IPAD, "iPad 10"],
  ]);
  const bothIos = () =>
    fakeMac({
      adb: { [PIXEL]: "device" },
      mux: muxEntry(IPHONE, "USB") + muxEntry(IPAD, "USB"),
      offer,
    });

  function shareEnv() {
    for (const name of ["ANDROID_SERIAL", "PYMOBILEDEVICE3_UDID"])
      vi.stubEnv(name, undefined);
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
  }

  const gate = ({ wait }: { wait?: string } = {}) => {
    const calls = { tries: 0, leaves: 0 };
    return {
      calls,
      memoryGate: () => ({
        try: () => {
          calls.tries += 1;
          return Promise.resolve(
            wait === undefined ? { ownAdmission: true } : { wait },
          );
        },
        leave: () => {
          calls.leaves += 1;
        },
      }),
    };
  };

  const options = (host: Partial<typeof SLOT_HOST> = {}) =>
    ({
      manual: true,
      command: "any device",
      signals: false,
      pollMs: 10,
      log: () => undefined,
      host: { ...SLOT_HOST, env: {}, ...host },
    }) as const;

  async function queues(dir: string, serials = [IPHONE, IPAD]) {
    return Promise.all(
      serials.map(async (serial) => {
        const { holders, waiters } = await readDesktopSlotStatus({
          admission: deviceAdmission({ serial, name: serial }, dir),
        });
        return { holders: holders.length, waiters: waiters.length };
      }),
    );
  }

  it("takes the iPad at once while another session holds the iPhone", async () => {
    shareEnv();
    const dir = await tempDir();
    using _held = await hold(dir, IPHONE, "iPhone SE");
    using slot = await acquireDeviceSlot("ios", options(), {
      host: bothIos(),
      dir,
    });
    expect(slot.dir).toBe(join(dir, IPAD));
    expect(process.env.PYMOBILEDEVICE3_UDID).toBe(IPAD);
    expect(await queues(dir)).toEqual([
      { holders: 1, waiters: 0 },
      { holders: 1, waiters: 0 },
    ]);
  });

  it("leaves the iPhone to the runs that name it while the iPad is free too", async () => {
    shareEnv();
    const dir = await tempDir();
    using slot = await acquireDeviceSlot("ios", options(), {
      host: bothIos(),
      dir,
    });
    expect(slot.dir).toBe(join(dir, IPAD));
  });

  it("takes the first device that frees when both are busy, with its token, and leaves the other queue", async () => {
    shareEnv();
    const dir = await tempDir();
    const iphone = await hold(dir, IPHONE, "iPhone SE");
    using _ipad = await hold(dir, IPAD, "iPad 10");
    const mac = bothIos();
    const own = options();
    const asked = SLOT_HOST.now();
    const waiter = acquireDeviceSlot("ios", own, { host: mac, dir });
    await expect
      .poll(() => queues(dir), PATIENT)
      .toEqual([
        { holders: 1, waiters: 1 },
        { holders: 1, waiters: 1 },
      ]);
    iphone.release();
    using slot = await waiter;
    expect(slot.dir).toBe(join(dir, IPHONE));
    expect(await queues(dir)).toEqual([
      { holders: 1, waiters: 0 },
      { holders: 1, waiters: 0 },
    ]);
    const { holders } = await readDesktopSlotStatus({
      admission: deviceAdmission({ serial: IPHONE, name: "iPhone SE" }, dir),
    });
    expect(own.host.env).toEqual({ [DEVICE_SLOT_ENV]: holders[0]!.token });
    expect(mac.calls.filter((call) => call.startsWith("handover"))).toEqual([
      `handover begin ${holders[0]!.token}`,
    ]);
    slot.release();
    expect(await readHistory(dir)).toEqual([
      expect.objectContaining({
        event: "hold",
        token: holders[0]!.token,
        device: "iPhone SE",
        wish: { kind: "class", platform: "ios" },
        command: "any device",
        admittedAt: holders[0]!.admittedAt,
        outcome: { kind: "released" },
      }),
    ]);
    const inOrder = [
      Temporal.Instant.fromEpochMilliseconds(asked).toString(),
      (await readHistory(dir))[0]!.queuedAt,
      holders[0]!.enqueuedAt,
    ];
    expect(inOrder.toSorted((a, b) => Temporal.Instant.compare(a, b))).toEqual(
      inOrder,
    );
  });

  it("gives two runs a device each when both devices free at once, and leaves no ticket", async () => {
    shareEnv();
    const dir = await tempDir();
    const held = [
      await hold(dir, IPHONE, "iPhone SE"),
      await hold(dir, IPAD, "iPad 10"),
    ];
    const waiters = [options(), options()].map((own) =>
      acquireDeviceSlot("ios", own, { host: bothIos(), dir }),
    );
    await expect
      .poll(() => queues(dir), PATIENT)
      .toEqual([
        { holders: 1, waiters: 2 },
        { holders: 1, waiters: 2 },
      ]);
    for (const slot of held) slot.release();
    const taken = await Promise.all(waiters);
    expect(taken.map((slot) => slot.dir).toSorted()).toEqual([
      join(dir, IPHONE),
      join(dir, IPAD),
    ]);
    for (const slot of taken) slot.release();
    expect(await queues(dir)).toEqual([
      { holders: 0, waiters: 0 },
      { holders: 0, waiters: 0 },
    ]);
    expect(
      (await readHistory(dir)).map((line) => "device" in line && line.device),
    ).toEqual(
      taken.map((slot) =>
        slot.dir === join(dir, IPAD) ? "iPad 10" : "iPhone SE",
      ),
    );
  });

  it("gives a second device back when it claims both at once", async () => {
    const dir = await tempDir();
    const won = new AbortController();
    const { calls, memoryGate } = gate();
    const env = {};
    await expect(
      acquireDesktopSlot({
        ...options({
          env,
          memoryGate: () => ({
            ...memoryGate(),
            try: () => {
              won.abort();
              return memoryGate().try();
            },
          }),
        }),
        race: { token: "shared", won },
        admission: emulatorAdmission(dir),
      }),
    ).rejects.toThrow(won.signal.reason as Error);
    expect(await queues(dir, [SLOT_EMULATOR])).toEqual([
      { holders: 0, waiters: 0 },
    ]);
    expect(calls).toEqual({ tries: 1, leaves: 1 });
    expect(env).toEqual({});
    expect(await readHistory(dir)).toEqual([]);
  });

  it("uses the device of the hold that it runs inside", async () => {
    shareEnv();
    const dir = await tempDir();
    using outer = await hold(dir, IPHONE, "iPhone SE");
    using inner = await acquireDeviceSlot(
      "ios",
      options({ env: { [DEVICE_SLOT_ENV]: outer.owner.token } }),
      { host: bothIos(), dir },
    );
    expect(inner.owner.token).toBe(outer.owner.token);
    expect(inner.reused).toBe(true);
  });

  it("takes the other device when the one that it got does not come back to usbmuxd", async () => {
    shareEnv();
    const dir = await tempDir();
    using _ipad = await hold(dir, IPAD, "iPad 10");
    const mac = fakeMac({ mux: muxEntry(IPAD, "USB"), offer });
    const waiter = acquireDeviceSlot(
      "ios",
      { ...options(), command: `check --phone ${IPHONE}` },
      { host: mac, dir },
    );
    await expect
      .poll(() => mac.calls, PATIENT)
      .toContain(`reenumerate ${IPHONE_PORT}`);
    _ipad.release();
    using slot = await waiter;
    expect(slot.dir).toBe(join(dir, IPAD));
    expect((await queues(dir))[0]).toEqual({ holders: 0, waiters: 0 });
    slot.release();
    const lines = await readHistory(dir);
    expect(lines).toMatchObject([
      { device: "iPhone SE", outcome: { kind: "unreachable" } },
      { device: "iPad 10", outcome: { kind: "released" } },
    ]);
    expect(lines[1]!.queuedAt).toBe(lines[0]!.queuedAt);
    const text = await readFile(join(dir, HISTORY_FILE), "utf8");
    for (const serial of [IPHONE, IPAD]) expect(text).not.toContain(serial);
  });

  it("takes the emulator for a manual hold while the Pixel is busy, and the Pixel first", async () => {
    shareEnv();
    const dir = await tempDir();
    const { calls, memoryGate } = gate();
    const take = () =>
      acquireDeviceSlot("android", options({ memoryGate }), {
        host: bothIos(),
        dir,
      });
    using pixel = await take();
    expect(pixel.dir).toBe(join(dir, PIXEL));
    expect(calls.tries).toBe(0);
    using emulator = await take();
    expect(emulator.dir).toBe(join(dir, SLOT_EMULATOR));
    expect(process.env.ANDROID_SERIAL).toBe(SLOT_EMULATOR);
  });

  it("leaves the Memory Gate when the Pixel is free before the gate opens", async () => {
    shareEnv();
    const dir = await tempDir();
    const held = await hold(dir, PIXEL, "Pixel 7a");
    const { calls, memoryGate } = gate({ wait: "the test keeps it closed" });
    const waiter = acquireDeviceSlot("android", options({ memoryGate }), {
      host: bothIos(),
      dir,
    });
    await expect.poll(() => calls.tries, PATIENT).toBeGreaterThan(0);
    held.release();
    using slot = await waiter;
    expect(slot.dir).toBe(join(dir, PIXEL));
    expect(calls.leaves).toBe(1);
    expect((await queues(dir, [SLOT_EMULATOR]))[0]!.waiters).toBe(0);
  });

  it("waits for the Pixel, and not for the emulator, when it measures", async () => {
    shareEnv();
    const dir = await tempDir();
    using _held = await hold(dir, PIXEL, "Pixel 7a");
    const { calls, memoryGate } = gate();
    const { manual: _manual, ...own } = options({ memoryGate });
    const waiter = acquireDeviceSlot(
      "android",
      { ...own, silenceMs: 60_000, waitMs: 50 },
      { host: bothIos(), dir },
    );
    await expect(waiter).rejects.toThrow(DesktopSlotBlockedError);
    await expect(waiter).rejects.toThrow("Device Slot of Pixel 7a");
    expect(calls.tries).toBe(0);
  });

  it("names each device when no device frees in time", async () => {
    const dir = await tempDir();
    using _iphone = await hold(dir, IPHONE, "iPhone SE");
    using _ipad = await hold(dir, IPAD, "iPad 10");
    const waiter = acquireDeviceSlot(
      "ios",
      { ...options(), waitMs: 50 },
      { host: bothIos(), dir },
    );
    await expect(waiter).rejects.toThrow(DesktopSlotBlockedError);
    await expect(waiter).rejects.toThrow(
      /Device Slot of iPad 10: not admitted[^]*Device Slot of iPhone SE: not admitted/,
    );
    const [line, ...others] = await readHistory(dir);
    expect(others).toEqual([]);
    expect(line).toMatchObject({
      event: "left",
      waitedFor: ["iPad 10", "iPhone SE"],
      wish: { kind: "class", platform: "ios" },
      outcome: { kind: "deadline" },
    });
    expect(
      reportHistory([line!], { now: SLOT_HOST.now(), sinceMs: 60_000 }),
    ).toMatchObject({ classes: [{ runs: 1, leftWithNoDevice: 1, got: {} }] });
  });

  it("does not take a device that its owner did not offer", async () => {
    await expect(
      acquireDeviceSlot("ios", options(), {
        host: fakeMac({ mux: muxEntry(IPHONE, "USB"), offer: new Map() }),
        dir: await tempDir(),
      }),
    ).rejects.toThrow(DeviceUnreachableError);
  });

  it("is in the status once, with each device that it waits for", async () => {
    shareEnv();
    const dir = await tempDir();
    const iphone = await hold(dir, IPHONE, "iPhone SE");
    using _ipad = await hold(dir, IPAD, "iPad 10");
    const exact = acquireDeviceSlot(
      "iphone",
      { ...options(), command: "only the iPhone" },
      { host: bothIos(), dir },
    );
    await expect
      .poll(async () => (await queues(dir))[0]!.waiters, PATIENT)
      .toBe(1);
    const any = acquireDeviceSlot("ios", options(), { host: bothIos(), dir });
    await expect
      .poll(async () => (await queues(dir))[0]!.waiters, PATIENT)
      .toBe(2);

    const shown = describeDevices(
      await readDeviceStatus({ dir, host: bothIos() }),
      SLOT_HOST.now(),
    );
    expect(shown.split("(any device)")).toHaveLength(2);
    expect(shown).toContain(
      `Waiting for the first free device of several:\n  iPhone SE (position 2 of 2) or iPad 10 (position 1 of 1): pid ${process.pid} (any device)`,
    );
    expect(shown).toContain(
      `  Device Queue:\n  1. pid ${process.pid} (only the iPhone)`,
    );
    _ipad.release();
    (await any).release();
    iphone.release();
    (await exact).release();

    const pixel = await hold(dir, PIXEL, "Pixel 7a");
    const { memoryGate } = gate({ wait: "the test keeps it closed" });
    const android = acquireDeviceSlot("android", options({ memoryGate }), {
      host: bothIos(),
      dir,
    });
    await expect
      .poll(
        async () =>
          describeDevices(
            await readDeviceStatus({ dir, host: bothIos() }),
            SLOT_HOST.now(),
          ),
        PATIENT,
      )
      .toContain(
        `  Pixel 7a (position 1 of 1) or Android emulator (position 1 of 1, at the Memory Gate): pid ${process.pid} (any device)`,
      );
    const unplugged = describeDevices(
      await readDeviceStatus({
        dir,
        host: { ...fakeMac(), run: () => Promise.resolve("") },
      }),
      SLOT_HOST.now(),
    );
    expect(unplugged).toContain(
      "  Android emulator (position 1 of 1, at the Memory Gate) or Device (position 1 of 1): ",
    );
    expect(unplugged.match(/at the Memory Gate/g)).toHaveLength(1);
    pixel.release();
    (await android).release();
  });
});

describe("the repair of adb", () => {
  it("leaves adb running when it lists every Android device", async () => {
    const mac = fakeMac({ adb: { [PIXEL]: "device" } });
    await repairAdb({ host: mac, dir: await tempDir() });
    expect(mac.calls).not.toContain("kill-server");
  });

  const FORWARD = `${EMULATOR} tcp:9224 localabstract:webview_devtools_remote_7`;

  it("waits until adb lists the lost phone, and puts the port forwards back", async () => {
    const mac = fakeMac({
      adb: { [EMULATOR]: "device" },
      forwards: [FORWARD],
      afterRestart: { [EMULATOR]: "device", [PIXEL]: "device" },
      rediscoveryMs: 3000,
    });
    const devices = await repairAdb({ host: mac, dir: await tempDir() });
    expect(findDevice(devices, "pixel").link).toBe("device");
    expect(mac.forwards).toEqual([FORWARD]);
  });

  it("leaves adb running while a session holds an Android device", async () => {
    const dir = await tempDir();
    using _hold = await hold(dir, EMULATOR, "Android emulator");
    const mac = fakeMac({ adb: { [EMULATOR]: "device" } });
    await expect(repairAdb({ host: mac, dir })).rejects.toThrow(
      DesktopSlotBlockedError,
    );
    expect(mac.calls).not.toContain("kill-server");
  });

  it.each([
    [IPHONE, "iPhone"],
    ["ios-simulator", "iOS simulator"],
  ])(
    "runs while a session holds %s, which uses no adb",
    async (serial, name) => {
      const dir = await tempDir();
      using _hold = await hold(dir, serial, name);
      const mac = fakeMac({ afterRestart: { [PIXEL]: "device" } });
      await repairAdb({ host: mac, dir });
      expect(mac.calls).toContain("kill-server");
    },
  );
});

describe("the handover of a hold of a phone", () => {
  const options = (env: Record<string, string> = {}) =>
    ({
      manual: true,
      command: "the reader check",
      signals: false,
      host: { ...SLOT_HOST, env },
    }) as const;

  it("begins each hold with the hold's token, before the command runs", async () => {
    const mac = fakeMac({ adb: { [PIXEL]: "device" } });
    using slot = await acquireDeviceSlot("pixel", options(), {
      host: mac,
      dir: await tempDir(),
    });
    expect(mac.calls).toContain(`handover begin ${slot.owner.token}`);
    await endDeviceHold(slot, mac);
    expect(mac.calls.filter((call) => call.startsWith("handover"))).toEqual([
      `handover begin ${slot.owner.token}`,
      `handover end ${slot.owner.token}`,
    ]);
  });

  it("ends a hold that code in this process takes before it frees the phone", async () => {
    const mac = fakeMac({ adb: { [PIXEL]: "device" } });
    const dir = await tempDir();
    {
      await using _held = await holdDevice("pixel", options(), {
        host: mac,
        dir,
      });
      expect(existsSync(join(dir, PIXEL, "slot-0"))).toBe(true);
    }
    const handovers = mac.calls.filter((call) => call.startsWith("handover"));
    expect(
      handovers.map((call) => call.split(" ").slice(0, 2).join(" ")),
    ).toEqual(["handover begin", "handover end"]);
    expect(new Set(handovers.map((call) => call.split(" ")[2])).size).toBe(1);
    expect(existsSync(join(dir, PIXEL, "slot-0"))).toBe(false);
  });

  it("leaves the begin and the end to the outer hold when a run is inside it", async () => {
    const dir = await tempDir();
    using held = await hold(dir, PIXEL, "Pixel 7a");
    const mac = fakeMac({ adb: { [PIXEL]: "device" } });
    using inner = await acquireDeviceSlot(
      "pixel",
      options({ [DEVICE_SLOT_ENV]: held.owner.token }),
      { host: mac, dir },
    );
    await endDeviceHold(inner, mac);
    expect(inner.reused).toBe(true);
    expect(mac.calls.filter((call) => call.startsWith("handover"))).toEqual([]);
  });
});

const SCRIPT = join(import.meta.dirname, "../scripts/device-slot.ts");
const MOBILE = join(
  import.meta.dirname,
  "../../../.agents/skills/obsidian-debug-mobile/scripts",
);
const CDP_EVAL = join(MOBILE, "cdp-eval.mjs");

const describePosix = describe.skipIf(process.platform === "win32");

describePosix("real processes", { timeout: 60_000 }, () => {
  async function start(args: readonly string[], env: Record<string, string>) {
    const child = spawn(process.execPath, args, {
      env: { ...process.env, [DEVICE_SLOT_ENV]: "", ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    onTestFinished(() => void child.kill());
    let output = "";
    const closed = once(child, "close");
    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (chunk: Buffer) => (output += String(chunk)));
    return {
      child,
      output: () => output,
      code: async () => (await closed)[0] as number | null,
      line: async (text: string) => {
        while (!output.includes(text)) await once(child.stdout, "data");
      },
    };
  }

  async function macWithEmulator({ pagePort = 0, cases = "" } = {}) {
    const dir = await tempDir();
    const bin = await tempDir();
    await writeFile(join(bin, "windows"), androidScreenDump(OBSIDIAN));
    await writeFile(
      join(bin, "adb"),
      `#!/bin/sh
case "$*" in
${cases}
*"dumpsys window"*) cat ${join(bin, "windows")} ;;
*pidof*) echo 7 ;;
*"forward tcp:0"*) echo ${pagePort} ;;
*) echo 'List of devices attached'; echo 'emulator-5999 device model:fake' ;;
esac
`,
    );
    await chmod(join(bin, "adb"), 0o755);
    await writeFile(
      join(bin, "test-devices.json"),
      JSON.stringify({ "emulator-5999": "Android emulator" }),
    );
    return {
      dir,
      env: {
        [DEVICE_DIR_ENV]: dir,
        [TEST_DEVICES_ENV]: join(bin, "test-devices.json"),
        PATH: `${bin}${delimiter}${process.env.PATH}`,
      },
    };
  }

  async function frozenPage(frozen: "before the call" | "during the call") {
    const server = createServer((request, response) => {
      if (frozen === "before the call") return;
      response.end(
        JSON.stringify([
          {
            type: "page",
            url: "http://localhost/",
            webSocketDebuggerUrl: `ws://${request.headers.host}/`,
          },
        ]),
      );
    });
    server.on("upgrade", (request, socket) => {
      const accept = createHash("sha1")
        .update(
          `${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`,
        )
        .digest("base64");
      socket.write(
        `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
      );
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    onTestFinished(() => {
      server.close();
      server.closeAllConnections();
    });
    return (server.address() as AddressInfo).port;
  }

  async function answeringPage(
    answer: (expression: string) => unknown,
    open = () => true,
  ) {
    const server = createServer((request, response) => {
      response.end(
        JSON.stringify(
          open()
            ? [
                {
                  type: "page",
                  url: "http://localhost/",
                  webSocketDebuggerUrl: `ws://${request.headers.host}/`,
                },
              ]
            : [],
        ),
      );
    });
    server.on("upgrade", (request, socket) => {
      const accept = createHash("sha1")
        .update(
          `${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`,
        )
        .digest("base64");
      socket.write(
        `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
      );
      let buffer = Buffer.alloc(0);
      socket.on("data", (chunk: Buffer) => {
        buffer = Buffer.concat([buffer, chunk]);
        for (let frame = readFrame(buffer); frame; frame = readFrame(buffer)) {
          buffer = buffer.subarray(frame.size);
          if (frame.opcode === 8) socket.end(Buffer.from([0x88, 0]));
          if (frame.opcode !== 1) continue;
          const { id, params } = JSON.parse(frame.text) as {
            id: number;
            params: { expression: string };
          };
          void Promise.resolve(answer(params.expression)).then((value) => {
            const text = Buffer.from(
              JSON.stringify({ id, result: { result: { value } } }),
            );
            const head =
              text.length < 126
                ? [0x81, text.length]
                : [0x81, 126, text.length >> 8, text.length & 255];
            socket.write(Buffer.concat([Buffer.from(head), text]));
          });
        }
      });
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    onTestFinished(() => {
      server.close();
      server.closeAllConnections();
    });
    return (server.address() as AddressInfo).port;
  }

  const run = (...rest: string[]) => [
    SCRIPT,
    "run",
    "--device",
    "emulator-5999",
    ...rest,
  ];

  it("gives the command the token and the serial, and passes its exit code through", async () => {
    const { dir, env } = await macWithEmulator();
    const held = await start(
      run(
        "--",
        "sh",
        "-c",
        `echo "serial $ANDROID_SERIAL"; grep -c "$${DEVICE_SLOT_ENV}" ${dir}/emulator-5999/slot-0/owner.json; exit 7`,
      ),
      env,
    );
    expect(await held.code()).toBe(7);
    expect(held.output()).toContain("serial emulator-5999\n1\n");
    const [line] = await readHistory(dir);
    expect(line).toMatchObject({
      event: "hold",
      device: "Android emulator",
      wish: { kind: "exact", platform: "android" },
      outcome: { kind: "exit", code: 7 },
    });
    const { queuedAt, admittedAt, readyAt, endedAt, releasedAt } =
      line as HoldLine;
    const steps = [queuedAt, admittedAt, readyAt!, endedAt!, releasedAt];
    expect(steps.toSorted((a, b) => Temporal.Instant.compare(a, b))).toEqual(
      steps,
    );
  });

  const owner = async (dir: string) =>
    JSON.parse(
      await readFile(
        join(dir, "emulator-5999/slot-0/owner.json"),
        "utf8",
      ).catch(() => "{}"),
    ) as Partial<SlotOwner>;

  it.each(["SIGTERM", "SIGINT"] as const)(
    "keeps the line of a hold whose holder %s ends",
    async (signal) => {
      const { dir, env } = await macWithEmulator();
      const held = await start(run("--", "sleep", "30"), env);
      await expect
        .poll(async () => (await owner(dir)).readyAt, { timeout: 20_000 })
        .toBeDefined();
      held.child.kill(signal);
      const code = 128 + constants.signals[signal];
      expect(await held.code()).toBe(code);
      expect(await readHistory(dir)).toMatchObject([
        {
          event: "hold",
          device: "Android emulator",
          endedAt: expect.any(String) as string,
          outcome: { kind: "exit", code },
        },
      ]);
    },
  );

  it("ends the line of a killed holder when it was last alive, not when the next run takes the device", async () => {
    const { dir, env } = await macWithEmulator();
    const path = join(dir, "emulator-5999/slot-0/owner.json");
    const epoch = (at: string) => Temporal.Instant.from(at).epochMilliseconds;
    const killed = await start(run("--", "sleep", "5"), env);
    await expect
      .poll(
        async () => {
          const { readyAt } = await owner(dir);
          return readyAt && (await stat(path)).mtimeMs - epoch(readyAt);
        },
        { timeout: 20_000 },
      )
      .toBeGreaterThan(1000);
    killed.child.kill("SIGKILL");
    await killed.code();

    const hourAgo = (at: string) =>
      Temporal.Instant.from(at).subtract({ hours: 1 }).toString();
    const gone = (await owner(dir)) as SlotOwner;
    const lastAlive = (await stat(path)).mtimeMs - 3600_000;
    await writeFile(
      path,
      JSON.stringify({
        ...gone,
        run: { ...gone.run, queuedAt: hourAgo(gone.run!.queuedAt) },
        admittedAt: hourAgo(gone.admittedAt),
        readyAt: hourAgo(gone.readyAt!),
      }),
    );
    await utimes(path, lastAlive / 1000, lastAlive / 1000);

    const next = await start(run("--", "true"), env);
    expect(await next.code()).toBe(0);
    const [line, after] = (await readHistory(dir)) as HoldLine[];
    expect(line).toMatchObject({
      outcome: { kind: "holder-gone" },
      estimatedRelease: true,
    });
    expect(Math.abs(epoch(line!.releasedAt) - lastAlive)).toBeLessThan(2);
    expect(after).toMatchObject({ outcome: { kind: "exit", code: 0 } });
    expect(after!.estimatedRelease).toBeUndefined();
  });

  it("keeps the command's own exit code, and prints the history of a class of devices", async () => {
    const { dir, env } = await macWithEmulator();
    const ran = await start(run("--", "true"), env);
    expect(await ran.code()).toBe(0);
    const shown = async (...args: string[]) => {
      const printed = await start([SCRIPT, "history", ...args], env);
      expect(await printed.code()).toBe(0);
      return printed.output();
    };
    expect(await shown("--device", "android")).toContain(
      "Android emulator: busy ",
    );
    expect(await shown("--device", "ios")).toContain("no run ended");
    const report = JSON.parse(await shown("--json", "--since", "1h")) as {
      runs: unknown[];
    };
    expect(report.runs).toEqual(await readHistory(dir));
  });

  it("puts back the builds that the hold put after its command ends and before the phone is free", async () => {
    const marker = join(await tempDir(), "ran");
    let owner = "";
    const handovers: { commandRan: boolean; held: boolean }[] = [];
    const { dir, env } = await macWithEmulator({
      pagePort: await answeringPage((expression) => {
        if (!expression.includes("builds.puts()")) return "{}";
        handovers.push({
          commandRan: existsSync(marker),
          held: existsSync(owner),
        });
        return JSON.stringify({
          vault: "ReaderFloor",
          opened: [],
          tabs: {},
          restored:
            handovers.length === 2
              ? [
                  {
                    id: "zotlit",
                    at: "2026-12-12T13:05:00.000Z",
                    hold: { token: "", pid: 1, command: "put", worktree: "/w" },
                    version: "2.0.0",
                    errors: [],
                  },
                ]
              : [],
          stay: [],
        });
      }),
    });
    owner = join(dir, "emulator-5999/slot-0/owner.json");
    const held = await start(run("--", "touch", marker), env);
    expect(await held.code()).toBe(0);
    expect(handovers).toEqual([
      { commandRan: false, held: true },
      { commandRan: true, held: true },
    ]);
    expect(held.output()).toContain(
      "Device Slot: put back the files of zotlit of before the put of 2026-12-12T13:05:00.000Z",
    );
  });

  it("starts Obsidian again when its page answered at the start of the hold and is gone at its end", async () => {
    const flags = await tempDir();
    const settled = JSON.stringify({
      vault: "ReaderFloor",
      restored: [],
      stay: [],
      opened: [],
      tabs: { main: {} },
    });
    const { env } = await macWithEmulator({
      cases: `*"am start"*) touch ${flags}/started ;;`,
      pagePort: await answeringPage(
        (expression) =>
          expression.includes("builds.puts()")
            ? settled
            : JSON.stringify({ vault: "ReaderFloor", visibility: "visible" }),
        () =>
          !existsSync(join(flags, "gone")) ||
          existsSync(join(flags, "started")),
      ),
    });
    const held = await start(run("--", "touch", join(flags, "gone")), env);
    expect(await held.code()).toBe(0);
    expect(held.output()).toContain(
      "Device Slot: the page showed a vault at the start of the hold and shows none now",
    );
    expect(held.output()).toContain(
      "Device Slot: Obsidian answers again after a new start.",
    );
  });

  it("turns airplane mode off at the end of a hold, and does the end of a hold that ended with no time for it", async () => {
    const flags = await tempDir();
    const { dir, env } = await macWithEmulator({
      cases: [
        `*airplane_mode_on*) if [ -e ${flags}/airplane ]; then echo 1; else echo 0; fi ;;`,
        `*"airplane-mode disable"*) rm ${flags}/airplane ;;`,
      ].join("\n"),
    });
    await mkdir(join(dir, "emulator-5999"), { recursive: true });
    await writeFile(
      join(dir, "emulator-5999/handover.json"),
      JSON.stringify({
        token: "gone",
        hold: { token: "gone", pid: 1, command: "an eval", worktree: "/w" },
        at: "2026-12-12T13:31:00.000Z",
        wifi: false,
        tabs: null,
      }),
    );
    const held = await start(run("--", "touch", join(flags, "airplane")), env);
    expect(await held.code()).toBe(0);
    expect(held.output()).toContain(
      "Device Slot: the hold that started at 2026-12-12T13:31:00.000Z (pid 1 (an eval) in /w) ended with no time for its end; doing it now, but not for its tabs.",
    );
    expect(held.output()).toContain(
      "Device Slot: airplane mode was on; turned it off.",
    );
    expect(existsSync(join(flags, "airplane"))).toBe(false);
    expect(existsSync(join(dir, "emulator-5999/handover.json"))).toBe(false);
  });

  it("leaves the tabs as they are at the begin after a hold that ended with no time for its end", async () => {
    const tabsOfPutBacks: string[] = [];
    const { dir, env } = await macWithEmulator({
      pagePort: await answeringPage((expression) => {
        if (!expression.includes("builds.puts()"))
          return JSON.stringify({
            vault: "ReaderFloor",
            visibility: "visible",
          });
        tabsOfPutBacks.push(
          expression.split("const tabs = ")[1]?.split(";")[0] ?? "",
        );
        return JSON.stringify({
          vault: "ReaderFloor",
          restored: [],
          stay: [],
          opened: [],
          reopened: false,
          tabs: { main: "of this hold" },
        });
      }),
    });
    await mkdir(join(dir, "emulator-5999"), { recursive: true });
    await writeFile(
      join(dir, "emulator-5999/handover.json"),
      JSON.stringify({
        token: "gone",
        hold: { token: "gone", pid: 1, command: "an eval", worktree: "/w" },
        at: "2026-12-12T13:31:00.000Z",
        wifi: false,
        tabs: { main: "of the hold that ended" },
      }),
    );
    const held = await start(run("--", "true"), env);
    expect(await held.code()).toBe(0);
    expect(tabsOfPutBacks).toEqual([
      "null",
      JSON.stringify({ main: "of this hold" }),
    ]);
  });

  function obsidianMobile(
    vaults: Record<string, Record<string, string>>,
    adapter: Record<string, unknown> = {},
  ) {
    const secrets = new Map(
      ["owner-key", "owner-session"].map((id) => [id, "invented"]),
    );
    const keychain = {
      listSecrets: () => [...secrets.keys()],
      setSecret: (id: string, value: string) => void secrets.set(id, value),
      deleteSecret: (id: string) => secrets.delete(id),
    };
    const stored: Record<string, string> = {};
    const databases = new Set<string>();
    const laidOut: string[] = [];
    const changed: string[] = [];
    const at = (path: string) => {
      const [vault = "", file] = path.split("/");
      return { vault, file };
    };
    class FS {
      readonly #directory: string;
      constructor(directory: string) {
        this.#directory = directory;
      }
      exists(path: string) {
        const { vault, file } = at(path);
        const files =
          this.#directory === "EXTERNAL" ? vaults[vault] : undefined;
        return files !== undefined && (file === undefined || file in files);
      }
      mkdir(path: string) {
        vaults[path] = {};
      }
      write(path: string, text: string) {
        const { vault, file = "" } = at(path);
        vaults[vault]![file] = text;
      }
      read(path: string) {
        const { vault, file = "" } = at(path);
        return vaults[vault]![file];
      }
      readdir() {
        return Object.keys(vaults).map((name) => ({ name }));
      }
      rmdir(path: string) {
        delete vaults[path];
      }
    }
    const appOf = (id: string) => ({
      appId: id,
      vault: {
        getName: () => id,
        configDir: ".obsidian",
        adapter: {
          fs: { uri: "file:///storage" },
          basePath: id,
          exists: () => false,
          mkdir: (path: string) => void changed.push(path),
          ...adapter,
        },
      },
      loadLocalStorage: (key: string) => stored[`${id}-${key}`] ?? null,
      plugins: { isEnabled: () => true, enabledPlugins: new Set<string>() },
      workspace: {
        layoutReady: true,
        getLayout: () => ({ type: "leaf", state: { type: `tab of ${id}` } }),
        changeLayout: () => laidOut.push(id),
        requestSaveLayout: Object.assign(() => undefined, {
          run: () => undefined,
        }),
      },
      secretStorage: Object.create(keychain) as typeof keychain,
    });
    const performance = { timeOrigin: 1 };
    let onStartPage = false;
    const load = (finishes = true) => {
      performance.timeOrigin += 5000;
      const id = stored["mobile-selected-vault"] ?? "Home";
      const startup = JSON.parse(stored[`${id}-last-startup`] ?? "{}") as {
        isOpening?: boolean;
      };
      onStartPage = startup.isOpening === true;
      page.app = onStartPage || !finishes ? undefined : appOf(id);
      if (!finishes)
        stored[`${id}-last-startup`] = JSON.stringify({ isOpening: true });
    };
    const page: Record<string, unknown> = createContext({
      FS,
      app: appOf("Home"),
      Capacitor: { Plugins: { Preferences: { set: () => undefined } } },
      document: {
        visibilityState: "visible",
        querySelector: (css: string) =>
          onStartPage && css.startsWith(".mobile-onboarding-vault-hint")
            ? {}
            : null,
      },
      performance,
      indexedDB: {
        databases: () => [...databases].map((name) => ({ name })),
        deleteDatabase: (name: string) => {
          databases.delete(name);
          const request: { onsuccess?: () => void } = {};
          queueMicrotask(() => request.onsuccess?.());
          return request;
        },
      },
      navigator: {
        storage: {
          getDirectory: () => ({
            getDirectoryHandle: () =>
              Promise.reject(new DOMException("none", "NotFoundError")),
          }),
        },
      },
      location: {
        reload: () => load(),
      },
      setTimeout: (step: () => void) => {
        step();
      },
    });
    page.localStorage = Object.defineProperties(stored, {
      getItem: { value: (key: string) => stored[key] ?? null },
      setItem: { value: (key: string, value: string) => (stored[key] = value) },
      removeItem: { value: (key: string) => delete stored[key] },
    });
    return {
      secrets,
      stored,
      databases,
      laidOut,
      changed,
      load,
      finishOpening: () => {
        const id = stored["mobile-selected-vault"] ?? "Home";
        stored[`${id}-last-startup`] = "{}";
        page.app = appOf(id);
      },
      answer: async (expression: string): Promise<unknown> => {
        try {
          return await runInContext(expression, page);
        } catch (error) {
          return String(error);
        }
      },
    };
  }

  const script = (name: string, ...args: string[]) =>
    `node ${join(MOBILE, name)} ${args.join(" ")}`;

  it("opens the vault again when Obsidian stops at its start page because the vault did not finish opening", async () => {
    const page = obsidianMobile({ Home: {} });
    page.stored["mobile-selected-vault"] = "Home";
    page.load(false);
    page.load();
    const { env } = await macWithEmulator({
      pagePort: await answeringPage(page.answer),
    });
    const held = await start(run("--", "true"), env);
    expect(await held.code()).toBe(0);
    expect(held.output()).toContain(
      "Obsidian shows its start page, because the vault Home did not finish opening",
    );
    expect(held.output()).not.toContain("gave no value");
    expect(JSON.parse(page.stored["Home-last-startup"]!)).toEqual({
      isOpening: false,
    });
  });

  it("waits for a vault that still opens at the end of a hold, and does not end Obsidian", async () => {
    const page = obsidianMobile({ Home: {} });
    const flags = await tempDir();
    const reloading = join(flags, "reloading");
    let pings = 0;
    const { env } = await macWithEmulator({
      cases: `*force-stop*) touch ${flags}/ended ;;`,
      pagePort: await answeringPage((expression) => {
        if (existsSync(reloading)) {
          pings += 1;
          if (pings === 1) page.load(false);
          if (pings === 3) page.finishOpening();
        }
        return page.answer(expression);
      }),
    });
    const held = await start(run("--", "touch", reloading), env);
    expect(await held.code()).toBe(0);
    expect(existsSync(join(flags, "ended"))).toBe(false);
    expect(held.output()).not.toContain("NOT REPAIRED");
  });

  it("refuses to delete the secrets that listSecrets gives, and lets a test delete its own", async () => {
    const page = obsidianMobile({ Home: {} });
    const { env } = await macWithEmulator({
      pagePort: await answeringPage(page.answer),
    });
    const loop = join(await tempDir(), "loop.js");
    await writeFile(
      loop,
      `(() => { for (const id of app.secretStorage.listSecrets()) app.secretStorage.deleteSecret(id); return "deleted"; })()`,
    );
    const refused = await start(
      run("--", "sh", "-c", script("eval.mjs", loop)),
      env,
    );
    await refused.code();
    expect(refused.output()).toContain("REFUSED: owner-key stays");
    expect([...page.secrets.keys()]).toEqual(["owner-key", "owner-session"]);

    page.secrets.clear();
    page.secrets.set("zotlit-test-key", "invented");
    const own = await start(
      run("--", "sh", "-c", script("eval.mjs", loop)),
      env,
    );
    await own.code();
    expect(own.output()).toContain("deleted");
    expect(page.secrets.size).toBe(0);
  });

  it("names the secrets of the owner that a hold lost, and no secret of a test", async () => {
    const page = obsidianMobile({ Home: {} });
    page.secrets.set("zotlit-test-old", "invented");
    const lost = join(await tempDir(), "lost");
    const { env } = await macWithEmulator({
      pagePort: await answeringPage((expression) => {
        if (existsSync(lost)) {
          page.secrets.delete("owner-session");
          page.secrets.delete("zotlit-test-old");
          page.secrets.set("added-in-the-hold", "invented");
        }
        return page.answer(expression);
      }),
    });
    const held = await start(run("--", "touch", lost), env);
    expect(await held.code()).toBe(0);
    expect(held.output()).toContain(
      "NOT REPAIRED: 1 of the 3 secrets of the start of the hold are gone from the keychain: owner-session.",
    );
  });

  it("names the two vaults, and leaves the tabs and names no lost secret, when a hold ends in another vault", async () => {
    const page = obsidianMobile({ Home: {}, Other: {} });
    const { env } = await macWithEmulator({
      pagePort: await answeringPage((expression) => {
        if (page.stored["mobile-selected-vault"] === "Other")
          page.secrets.clear();
        return page.answer(expression);
      }),
    });
    const open = join(await tempDir(), "open.js");
    await writeFile(
      open,
      `(localStorage.setItem("mobile-selected-vault", "Other"), location.reload())`,
    );
    const held = await start(
      run("--", "sh", "-c", script("eval.mjs", open)),
      env,
    );
    await held.code();
    expect(held.output()).toContain(
      "NOT REPAIRED: the hold began in the vault Home and ended in Other.",
    );
    expect(held.output()).not.toContain("are gone from the keychain");
    expect(page.laidOut).toEqual([]);
  });

  it("removes the test vault that a hold leaves open, with the secrets of the test only", async () => {
    const vaults: Record<string, Record<string, string>> = { Home: {} };
    const page = obsidianMobile(vaults);
    page.secrets.set("zotlit-test-of-another", "invented");
    const { env } = await macWithEmulator({
      pagePort: await answeringPage(page.answer),
    });
    const secret = join(await tempDir(), "secret.js");
    await writeFile(
      secret,
      `app.secretStorage.setSecret("zotlit-test-key", "invented")`,
    );
    const held = await start(
      run(
        "--",
        "sh",
        "-c",
        `${script("disposable-vault.mjs", "make")}; ${script("eval.mjs", secret)}; exit 7`,
      ),
      env,
    );
    expect(await held.code()).toBe(7);
    expect(Object.keys(vaults)).toEqual(["Home"]);
    expect(page.stored["mobile-selected-vault"]).toBe("Home");
    expect([...page.secrets.keys()]).toEqual([
      "owner-key",
      "owner-session",
      "zotlit-test-of-another",
    ]);
    expect(held.output()).not.toContain("NOT REPAIRED");
  });

  it("removes the test vault that an earlier hold left behind the open vault", async () => {
    const vaults: Record<string, Record<string, string>> = {
      Home: {},
      Work: {},
      ZotLitTest: { ".zotlit-test-vault.json": '{"home":"Work"}' },
    };
    const page = obsidianMobile(vaults);
    page.databases.add("ZotLitTest-cache");
    const { env } = await macWithEmulator({
      pagePort: await answeringPage(page.answer),
    });
    const held = await start(run("--", "true"), env);
    expect(await held.code()).toBe(0);
    expect(Object.keys(vaults)).toEqual(["Home", "Work"]);
    expect([...page.databases]).toEqual([]);
    expect(page.stored["mobile-selected-vault"]).toBeUndefined();
  });

  it("puts only a build that connects to the simulated Zotero of the vault", async () => {
    const page = obsidianMobile({ Home: {} });
    const { env } = await macWithEmulator({
      pagePort: await answeringPage(page.answer),
    });
    const put = async (mainJs: string) => {
      const build = await tempDir();
      await writeFile(join(build, "manifest.json"), '{"id":"zotlit"}');
      await writeFile(join(build, "main.js"), mainJs);
      const held = await start(
        run(
          "--",
          "sh",
          "-c",
          script("install.mjs", "put", "--vault", "Home", build),
        ),
        env,
      );
      await held.code();
      return held.output();
    };
    const release = 'const api = "https://api.zotero.org";';
    const development = `${release} load("zotlit-zotero-web-api-url");`;
    page.stored["Home-zotlit-zotero-web-api-url"] = "http://127.0.0.1:5000";

    expect(await put(release)).toContain("put apps/obsidian/dist-dev");
    expect(page.changed).toEqual([]);
    await put(development);
    expect(page.changed).toEqual([".obsidian/plugins/zotlit"]);

    page.changed.length = 0;
    delete page.stored["Home-zotlit-zotero-web-api-url"];
    await put(release);
    expect(page.changed).toEqual([".obsidian/plugins/zotlit"]);
  });

  it("records the commit of a kept build, and names it at the next hold and in the status", async () => {
    const repos = await makeGitRepos();
    onTestFinished(() => repos.dispose());
    const build = await repos.clone("build");
    const sha = await git(build, "rev-parse", "HEAD");
    await writeFile(join(build, "manifest.json"), '{"id":"zotlit"}');
    await writeFile(join(build, "main.js"), "not committed");

    const plugin = ".obsidian/plugins/zotlit";
    const files = new Map<string, string>();
    const page = obsidianMobile(
      { Home: {} },
      {
        exists: (path: string) =>
          path === ".obsidian/plugins" || files.has(path),
        list: () => ({ folders: [plugin], files: [] }),
        read: (path: string) => files.get(path),
        write: (path: string, text: string) => void files.set(path, text),
      },
    );
    const { env } = await macWithEmulator({
      pagePort: await answeringPage(page.answer),
    });
    const putThenKeep = [
      script("install.mjs", "put", "--vault", "Home", build),
      script(
        "install.mjs",
        "keep",
        "--vault",
        "Home",
        "--reason",
        "trial",
        "zotlit",
      ),
    ].join("; ");
    const held = await start(run("--", "sh", "-c", putThenKeep), env);
    expect(await held.code(), held.output()).toBe(0);

    const commit = `commit ${sha.slice(0, 9)} with uncommitted changes, not on next`;
    const status = await start([SCRIPT, "status"], env);
    await status.code();
    expect(status.output()).toMatch(
      /Kept build, as of the hold of \d{4}-\d\d-\d\d \d\d:\d\d UTC: zotlit in Home since /,
    );
    expect(status.output()).toContain(commit);

    const later = await start(run("--", "true"), env);
    await later.code();
    expect(later.output()).toContain(
      `Home holds a build of zotlit that stays after its hold, ${commit}`,
    );
  });

  it("makes a disposable vault, and removes only that vault and its data", async () => {
    const vaults: Record<string, Record<string, string>> = {
      Home: { "A note.md": "theirs" },
      "ZotLitTest-notes": { "A note.md": "theirs" },
    };
    const page = obsidianMobile(vaults);
    page.stored["ZotLitTest-notes-tab"] = "theirs";
    page.databases.add("Home-cache").add("ZotLitTest-notes-cache");
    const { env } = await macWithEmulator({
      pagePort: await answeringPage((expression) => {
        if (page.stored["mobile-selected-vault"] === "ZotLitTest") {
          page.stored["ZotLitTest-tab"] = "of the test";
          page.databases.add("ZotLitTest-cache");
        }
        return page.answer(expression);
      }),
    });
    const inHold = async (...commands: string[]) => {
      const calls = commands.map(
        (command) =>
          `${script("disposable-vault.mjs", command)}; echo "${command} exits $?"`,
      );
      const held = await start(run("--", "sh", "-c", calls.join("; ")), env);
      await held.code();
      return held.output();
    };
    const output = await inHold("make", "make", "remove");
    expect(output.match(/\w+ exits \d/g)).toEqual([
      "make exits 0",
      "make exits 1",
      "remove exits 0",
    ]);
    expect(page.stored).toEqual({
      "mobile-selected-vault": "Home",
      "ZotLitTest-notes-tab": "theirs",
    });
    expect([...page.databases]).toEqual([
      "Home-cache",
      "ZotLitTest-notes-cache",
    ]);
    expect(Object.keys(vaults)).toEqual(["Home", "ZotLitTest-notes"]);
    expect([...page.secrets.keys()]).toEqual(["owner-key", "owner-session"]);

    vaults.ZotLitTest = { "A note.md": "theirs" };
    const refused = await inHold("remove");
    expect(refused).toContain("remove exits 1");
    expect(refused).toContain("has no marker");
    expect(vaults.ZotLitTest).toEqual({ "A note.md": "theirs" });
  });

  it(
    "gives the put-back at the end of a hold the time of a plugin enable",
    { timeout: 60_000 },
    async () => {
      let putBacks = 0;
      const { env } = await macWithEmulator({
        pagePort: await answeringPage(async (expression) => {
          if (!expression.includes("builds.puts()"))
            return JSON.stringify({
              vault: "ReaderFloor",
              visibility: "visible",
            });
          putBacks += 1;
          if (putBacks === 2) await delay(16_000);
          return JSON.stringify({
            vault: "ReaderFloor",
            restored: [],
            stay: [],
            opened: [],
            tabs: {},
          });
        }),
      });
      const held = await start(run("--", "true"), env);
      expect(await held.code()).toBe(0);
      expect(putBacks).toBe(2);
      expect(held.output()).not.toContain("put-back failed");
    },
  );

  it(
    "connects the open Wi-Fi network of the start of a hold again when it does not come back after airplane mode",
    { timeout: 90_000 },
    async () => {
      const flags = await tempDir();
      await writeFile(join(flags, "wifi"), "");
      const { env } = await macWithEmulator({
        cases: [
          `*airplane_mode_on*) if [ -e ${flags}/airplane ]; then echo 1; else echo 0; fi ;;`,
          `*"airplane-mode disable"*) rm ${flags}/airplane ;;`,
          `*"wifi status"*) if [ -e ${flags}/wifi ]; then echo 'Wifi is connected to "Lab Net"'; echo 'WifiInfo: SSID: "Lab Net", Security type: 0, Net ID: 0'; else echo 'Wifi is enabled'; fi ;;`,
          `*"connect-network 'Lab Net' open"*) touch ${flags}/wifi ;;`,
        ].join("\n"),
      });
      const held = await start(
        run("--", "sh", "-c", `touch ${flags}/airplane; rm ${flags}/wifi`),
        env,
      );
      expect(await held.code()).toBe(0);
      expect(held.output()).toContain(
        "Device Slot: the Wi-Fi did not come back in 20 s; connected its open network of the start of the hold again.",
      );
      expect(held.output()).not.toContain("NOT REPAIRED");
      expect(existsSync(join(flags, "wifi"))).toBe(true);
    },
  );

  it(
    "connects the open Wi-Fi network of the start of a hold again at once when airplane mode is off",
    { timeout: 60_000 },
    async () => {
      const flags = await tempDir();
      const { dir, env } = await macWithEmulator({
        cases: [
          `*airplane_mode_on*) echo 0 ;;`,
          `*"wifi status"*) echo status >> ${flags}/calls; if [ -e ${flags}/wifi ]; then echo 'Wifi is connected to "Lab Net"'; echo 'WifiInfo: SSID: "Lab Net", Security type: 0, Net ID: 0'; else echo 'Wifi is not connected'; fi ;;`,
          `*"connect-network 'Lab Net' open"*) echo connect >> ${flags}/calls; touch ${flags}/wifi ;;`,
        ].join("\n"),
      });
      await mkdir(join(dir, "emulator-5999"), { recursive: true });
      await writeFile(
        join(dir, "emulator-5999/handover.json"),
        JSON.stringify({
          token: "gone",
          hold: { token: "gone", pid: 1, command: "an eval", worktree: "/w" },
          at: "2026-12-12T13:31:00.000Z",
          wifi: true,
          joined: { ssid: "Lab Net", open: true },
          tabs: null,
        }),
      );
      const held = await start(run("--", "true"), env);
      expect(await held.code()).toBe(0);
      expect(held.output()).toContain(
        "Device Slot: the Wi-Fi did not come back in 2 s; connected its open network of the start of the hold again.",
      );
      const calls = (await readFile(join(flags, "calls"), "utf8")).split("\n");
      expect(calls.indexOf("connect")).toBe(3);
    },
  );

  it("reads the Wi-Fi again before a reconnect, and sends none when the Wi-Fi is back", async () => {
    const flags = await tempDir();
    const { dir, env } = await macWithEmulator({
      cases: [
        `*airplane_mode_on*) echo 0 ;;`,
        `*"wifi status"*) if [ -e ${flags}/read ]; then echo 'Wifi is connected to "Lab Net"'; echo 'WifiInfo: SSID: "Lab Net", Security type: 0, Net ID: 0'; else touch ${flags}/read; echo 'Wifi is not connected'; fi ;;`,
        `*"connect-network"*) touch ${flags}/reconnected ;;`,
      ].join("\n"),
    });
    await mkdir(join(dir, "emulator-5999"), { recursive: true });
    await writeFile(
      join(dir, "emulator-5999/handover.json"),
      JSON.stringify({
        token: "gone",
        hold: { token: "gone", pid: 1, command: "an eval", worktree: "/w" },
        at: "2026-12-12T13:31:00.000Z",
        wifi: true,
        joined: { ssid: "Lab Net", open: true },
        tabs: null,
      }),
    );
    const held = await start(run("--", "true"), env);
    expect(await held.code()).toBe(0);
    expect(existsSync(join(flags, "reconnected"))).toBe(false);
    expect(held.output()).not.toContain("connected its open network");
  });

  it("refuses a call from outside the command of a hold, also with the hold's token, and caps a hold without --measure", async () => {
    const { dir, env } = await macWithEmulator();
    const held = await start(run("--", "sleep", "30"), env);
    const path = join(dir, "emulator-5999/slot-0/owner.json");
    await expect
      .poll(() => readFile(path, "utf8").catch(() => ""), { timeout: 10_000 })
      .toContain('"readyAt"');
    const owner = JSON.parse(await readFile(path, "utf8")) as SlotOwner;
    expect(
      Temporal.Instant.from(owner.capEndsAt!).epochMilliseconds -
        Temporal.Instant.from(owner.admittedAt).epochMilliseconds,
    ).toBe(MANUAL_HOLD_CAP_MS);
    const outside = await start([CDP_EVAL, "-"], {
      ...env,
      [DEVICE_SLOT_ENV]: owner.token,
    });
    expect(await outside.code()).toBe(5);
    expect(outside.output()).toContain(
      `NO HOLD: this call runs outside the command of the hold of pid ${owner.pid}`,
    );
    const evicted = await start([SCRIPT, "evict", owner.token], env);
    expect(await evicted.code()).toBe(0);
    expect(await held.code()).toBe(143);
    expect(await readHistory(dir)).toMatchObject([
      { token: owner.token, outcome: { kind: "evicted" } },
    ]);
  });

  it.each(["SIGTERM", "SIGINT"] as const)(
    "leaves no ticket when %s ends a run that waits for several devices",
    async (signal) => {
      const { dir, env } = await macWithEmulator();
      const serials = ["emulator-5999", SLOT_EMULATOR];
      const held = await Promise.all(
        serials.map((serial) => hold(dir, serial, serial)),
      );
      onTestFinished(() => {
        for (const slot of held) slot.release();
      });
      const waiting = await start(
        [SCRIPT, "run", "--device", "android", "--", "true"],
        env,
      );
      const tickets = async () =>
        (
          await Promise.all(
            serials.map((serial) =>
              readdir(join(dir, serial, "queue")).catch(() => []),
            ),
          )
        ).map((names) => names.length);
      await expect.poll(tickets, { timeout: 10_000 }).toEqual([1, 1]);
      waiting.child.kill(signal);
      expect(await waiting.code()).toBe(128 + constants.signals[signal]);
      expect(await tickets()).toEqual([0, 0]);
      expect(await readHistory(dir)).toMatchObject([
        {
          event: "left",
          waitedFor: ["Android emulator", "Android emulator"],
          outcome: { kind: "exit", code: 128 + constants.signals[signal] },
        },
      ]);
    },
  );

  async function macWithHangingEnd() {
    const flags = await tempDir();
    const mac = await macWithEmulator({
      cases: `*airplane_mode_on*) if [ -e ${flags}/hang ]; then echo $$ > ${flags}/end; sleep 600; fi; echo 0 ;;`,
    });
    const endPid = async () => {
      await expect
        .poll(() => existsSync(join(flags, "end")), { timeout: 20_000 })
        .toBe(true);
      return Number(await readFile(join(flags, "end"), "utf8"));
    };
    const owner = async () =>
      JSON.parse(
        await readFile(
          join(mac.dir, "emulator-5999/slot-0/owner.json"),
          "utf8",
        ),
      ) as SlotOwner;
    return { ...mac, flags, endPid, owner };
  }

  it("ends the end step of a hold that evict ends before the phone is free", async () => {
    const mac = await macWithHangingEnd();
    const held = await start(
      run("--", "touch", join(mac.flags, "hang")),
      mac.env,
    );
    const end = await mac.endPid();
    onTestFinished(() => {
      if (alive(end)) process.kill(end, "SIGKILL");
    });
    const evicted = await start(
      [SCRIPT, "evict", (await mac.owner()).token],
      mac.env,
    );
    expect(await evicted.code()).toBe(0);
    expect(alive(end)).toBe(false);
    expect(existsSync(join(mac.dir, "emulator-5999/slot-0"))).toBe(false);
    expect(await held.code()).toBe(0);
  });

  it("ends the end step of a killed holder before the next hold takes the phone", async () => {
    const mac = await macWithHangingEnd();
    await start(run("--", "touch", join(mac.flags, "hang")), mac.env);
    const end = await mac.endPid();
    onTestFinished(() => {
      if (alive(end)) process.kill(end, "SIGKILL");
    });
    const { pid } = await mac.owner();
    process.kill(pid, "SIGKILL");
    await expect.poll(() => alive(pid), { timeout: 10_000 }).toBe(false);
    await rm(join(mac.flags, "hang"));
    const next = await start(
      run(
        "--",
        "sh",
        "-c",
        `kill -0 ${end} && echo "old end runs" || echo "old end gone"`,
      ),
      mac.env,
    );
    expect(await next.code()).toBe(0);
    expect(next.output()).toContain("old end gone");
  });

  async function fakeInspector(): Promise<string> {
    const dir = await tempDir();
    await mkdir(join(dir, "pymobiledevice3/cli"), { recursive: true });
    await writeFile(join(dir, "pymobiledevice3/__init__.py"), "");
    await writeFile(join(dir, "pymobiledevice3/cli/__init__.py"), "");
    await writeFile(
      join(dir, "pymobiledevice3/lockdown.py"),
      "async def create_using_usbmux(serial=None):\n    return serial\n",
    );
    await writeFile(
      join(dir, "page.mjs"),
      `import { createInterface } from "node:readline";
import { createContext, runInContext } from "node:vm";
const page = createContext({ performance: { timeOrigin: 1 } });
for await (const line of createInterface({ input: process.stdin })) {
  const value = runInContext(JSON.parse(line), page);
  process.stdout.write(JSON.stringify(value ?? null) + "\\n");
}
`,
    );
    await writeFile(
      join(dir, "pymobiledevice3/cli/webinspector.py"),
      `import asyncio
import contextlib
import json
import subprocess
from types import SimpleNamespace


class Session:
    def __init__(self):
        self.page = subprocess.Popen([${JSON.stringify(process.execPath)}, ${JSON.stringify(join(dir, "page.mjs"))}], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)

    async def runtime_enable(self):
        pass

    async def runtime_evaluate(self, expression, return_by_value=False):
        if len(json.dumps(json.dumps(expression))) > 6000:
            await asyncio.sleep(3600)
        self.page.stdin.write(json.dumps(expression) + "\\n")
        self.page.stdin.flush()
        return json.loads(self.page.stdout.readline())


class Inspector:
    async def get_open_application_pages(self, timeout=1):
        return [SimpleNamespace(application=SimpleNamespace(bundle="md.obsidian"), page=SimpleNamespace(web_url="capacitor://localhost"))]

    async def inspector_session(self, application, page):
        return Session()


@contextlib.asynccontextmanager
async def webinspector_service(lockdown):
    yield Inspector()
`,
    );
    return dir;
  }

  it("gives the page of an iPhone an expression above the message limit of its inspector in parts", async () => {
    const inspector = await fakeInspector();
    const text = `a"b\\c${String.fromCodePoint(0xe9, 0x1f600)} `.repeat(20_000);
    const evaluation = spawn(
      "python3",
      [
        "-c",
        `import asyncio, sys, ios_page
from pymobiledevice3.cli.webinspector import webinspector_service

async def main():
    async with webinspector_service(None) as inspector:
        return await ios_page.settle(await ios_page.attach(inspector), sys.stdin.read(), 20)

code, line = asyncio.run(main())
print(line)
sys.exit(code)`,
      ],
      {
        env: {
          ...process.env,
          PYTHONDONTWRITEBYTECODE: "1",
          PYTHONPATH: [MOBILE, inspector].join(delimiter),
        },
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    onTestFinished(() => void evaluation.kill());
    let output = "";
    for (const stream of [evaluation.stdout, evaluation.stderr])
      stream.on("data", (chunk: Buffer) => (output += String(chunk)));
    const closed = once(evaluation, "close");
    evaluation.stdin.end(
      `await Promise.resolve(${JSON.stringify(text)}).then((s) => s === ${JSON.stringify(text)} && s.length)`,
    );
    expect((await closed)[0]).toBe(0);
    expect(output.trim()).toBe(String(text.length));
  });

  it("refuses an evaluation whose hold is over", async () => {
    const { env } = await macWithEmulator();
    const evaluation = await start([CDP_EVAL, "-"], {
      ...env,
      [DEVICE_SLOT_ENV]: "a token of an ended hold",
    });
    expect(await evaluation.code()).toBe(5);
    expect(evaluation.output()).toContain("NO HOLD");
  });

  it.each([
    { script: "cdp-eval.mjs", frozen: "before the call" },
    { script: "cdp-eval.mjs", frozen: "during the call" },
    { script: "cdp-watch.mjs", frozen: "before the call" },
  ] as const)(
    "ends $script at its deadline when Android froze Obsidian $frozen",
    { timeout: 10_000 },
    async ({ script, frozen }) => {
      const { dir, env } = await macWithEmulator({
        pagePort: await frozenPage(frozen),
      });
      using held = await hold(dir, "emulator-5999", "Android emulator");
      const call = await start(
        [join(MOBILE, script), join(MOBILE, "ios-ping.js"), "1"],
        { ...env, [DEVICE_SLOT_ENV]: held.owner.token },
      );
      expect(await call.code()).toBe(1);
      expect(call.output()).toContain("TIMEOUT");
    },
  );
});

function readFrame(
  buffer: Buffer,
): { opcode: number; text: string; size: number } | undefined {
  if (buffer.length < 2) return undefined;
  let length = buffer[1]! & 0x7f;
  let offset = 2;
  if (length === 126) {
    if (buffer.length < 4) return undefined;
    length = buffer.readUInt16BE(2);
    offset = 4;
  }
  const mask = buffer.subarray(offset, offset + 4);
  offset += 4;
  if (buffer.length < offset + length) return undefined;
  const payload = Buffer.from(buffer.subarray(offset, offset + length));
  for (let index = 0; index < payload.length; index++)
    payload[index] = payload[index]! ^ mask[index % 4]!;
  return {
    opcode: buffer[0]! & 0x0f,
    text: payload.toString(),
    size: offset + length,
  };
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
