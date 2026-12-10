import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";

import {
  acquireDesktopSlot,
  DesktopSlotBlockedError,
  SLOT_HOST,
} from "./desktop-slot.ts";
import type { Device, DeviceHost } from "./device-slot.ts";
import {
  describeDevices,
  DEVICE_DIR_ENV,
  DEVICE_SLOT_ENV,
  deviceAdmission,
  DeviceUnreachableError,
  findDevice,
  readDevices,
  readDeviceStatus,
  repairAdb,
} from "./device-slot.ts";

const PIXEL = "PIXEL0SERIAL00";
const IPHONE = "00001111-0000AAAABBBBCCCC";
const EMULATOR = "emulator-5554";

const IOREG = `+-o USB2.0 Hub@02100000  <class IOUSBHostDevice, id 0x10015921d, registered>
      "USB Serial Number" = "0000000000000000"
      "USB Product Name" = "USB2.0 Hub"
      "idVendor" = 1452
+-o Pixel 7a@02110000  <class IOUSBHostDevice, id 0x10015928a, registered>
      "USB Serial Number" = "${PIXEL}"
      "USB Product Name" = "Pixel 7a"
      "idVendor" = 6353
+-o iPhone@02140000  <class IOUSBHostDevice, id 0x10015924e, registered>
      "USB Serial Number" = "000011110000AAAABBBBCCCC"
      "USB Product Name" = "iPhone"
      "idVendor" = 1452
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
}: {
  adb?: Record<string, string>;
  mux?: string;
  forwards?: string[];
  afterRestart?: Record<string, string>;
  rediscoveryMs?: number;
  locked?: boolean;
} = {}): FakeMac {
  let listed = adb;
  let sinceRestart = 0;
  const mac: FakeMac = {
    calls: [],
    forwards: [...forwards],
    usbmux: () => Promise.resolve(mux),
    sleep: (ms) => {
      sinceRestart += ms;
      if (mac.calls.includes("start-server") && sinceRestart >= rediscoveryMs)
        listed = afterRestart;
      return Promise.resolve();
    },
    run: (command, args) => {
      if (command === "ioreg") return Promise.resolve(IOREG);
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
      },
      {
        serial: IPHONE,
        platform: "ios",
        name: "iPhone",
        link: "device",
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
      name: "adb lost the phone",
      query: "pixel",
      mac: {},
      why: "adb does not list the phone",
    },
    {
      name: "the owner has not allowed USB debugging",
      query: "pixel",
      mac: { adb: { [PIXEL]: "unauthorized" } },
      why: "Allow USB debugging?",
    },
    {
      name: "adb reports it offline",
      query: "pixel",
      mac: { adb: { [PIXEL]: "offline" } },
      why: "adb reports it as offline",
    },
    {
      name: "usbmuxd lost the phone",
      query: "iphone",
      mac: {},
      why: "usbmuxd does not list the phone",
    },
    {
      name: "usbmuxd sees the iPhone on Wi-Fi only",
      query: "iphone",
      mac: { mux: muxEntry(IPHONE, "Network") },
      why: "usbmuxd does not list the phone",
    },
    {
      name: "no cable is in",
      query: "nokia",
      mac: {},
      why: "is not connected to this Mac",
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

describe("the status", () => {
  it("tells a device in use from one that is out of reach", async () => {
    const dir = await tempDir();
    using _hold = await hold(dir, PIXEL, "Pixel 7a");
    const status = await readDeviceStatus({
      dir,
      host: fakeMac({ adb: { [PIXEL]: "device", [EMULATOR]: "device" } }),
    });
    const [pixel, pixelUse, iphone, iphoneUse, emulator, emulatorUse] =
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

  it("reads a phone whose screen is off and shows no app in front", async () => {
    const status = await readDeviceStatus({
      dir: await tempDir(),
      host: fakeMac({ adb: { [PIXEL]: "device" }, locked: true }),
    });
    expect(describeDevices(status, SLOT_HOST.now())).toContain(
      `(${PIXEL}): reachable; the screen is off.`,
    );
  });

  it("keeps a held device in the list after its cable is out", async () => {
    const dir = await tempDir();
    using _hold = await hold(dir, "UNPLUGGED", "Pixel 9");
    const status = await readDeviceStatus({ dir, host: fakeMac() });
    expect(describeDevices(status, SLOT_HOST.now())).toContain(
      "(UNPLUGGED): NOT REACHABLE: it is not connected to this Mac.\n  In use: ",
    );
  });
});

describe("the repair of adb", () => {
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

  it("runs while a session holds the iPhone, which uses no adb", async () => {
    const dir = await tempDir();
    using _hold = await hold(dir, IPHONE, "iPhone");
    const mac = fakeMac({ afterRestart: { [PIXEL]: "device" } });
    await repairAdb({ host: mac, dir });
    expect(mac.calls).toContain("kill-server");
  });
});

const SCRIPT = join(import.meta.dirname, "../scripts/device-slot.ts");
const CDP_EVAL = join(
  import.meta.dirname,
  "../../../.agents/skills/obsidian-debug/mobile/cdp-eval.mjs",
);

describe.skipIf(
  process.env.GITHUB_ACTIONS === "true" || process.platform === "win32",
)("real processes", { timeout: 60_000 }, () => {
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
      output: () => output,
      code: async () => (await closed)[0] as number | null,
      line: async (text: string) => {
        while (!output.includes(text)) await once(child.stdout, "data");
      },
    };
  }

  async function macWithEmulator() {
    const dir = await tempDir();
    const bin = await tempDir();
    await writeFile(
      join(bin, "adb"),
      "#!/bin/sh\necho 'List of devices attached'\necho 'emulator-5999 device model:fake'\n",
    );
    await chmod(join(bin, "adb"), 0o755);
    return {
      dir,
      env: {
        [DEVICE_DIR_ENV]: dir,
        PATH: `${bin}${delimiter}${process.env.PATH}`,
      },
    };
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
  });

  it("renews the Lease of a measurement on its output", async () => {
    const { dir, env } = await macWithEmulator();
    const held = await start(
      run("--measure", "--", "sh", "-c", "sleep 1; echo step; sleep 600"),
      env,
    );
    await held.line("step");
    const owner = JSON.parse(
      await readFile(join(dir, "emulator-5999/slot-0/owner.json"), "utf8"),
    ) as { pid: number; progress: { what: string } };
    expect(owner.progress.what).toBe("output");
    const evicted = await start([SCRIPT, "evict", String(owner.pid)], env);
    expect(await evicted.code()).toBe(0);
    expect(await held.code()).toBe(143);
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
});
