#!/usr/bin/env node

import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import { AVD, SERIAL } from "#android-emulator";
import {
  ADMISSION_DEADLINE_MS,
  DesktopSlotBlockedError,
  EXIT_ADMISSION_BLOCKED,
  EXIT_LEASE_ENDED,
  formatDuration,
  KILL_AFTER_MS,
  MAX_LEASE_MS,
  NOTICE_MS,
  parseDuration,
} from "#desktop-slot";
import {
  describeHistory,
  HISTORY_CAP_BYTES,
  HISTORY_FILE,
  readHistory,
  reportHistory,
} from "#device-history";
import {
  acquireDeviceSlot,
  describeDevices,
  DEVICE_DIR_ENV,
  DEVICE_SLOT_ENV,
  deviceStateDir,
  deviceWish,
  endDeviceHold,
  DeviceUnreachableError,
  EMULATOR_DEVICE,
  MANUAL_HOLD_CAP_MS,
  evictDeviceSlot,
  EXIT_DEVICE_UNREACHABLE,
  holdsEmulator,
  isEmulatorQuery,
  linkProblem,
  MEASURE_SILENCE_MS,
  readDeviceStatus,
  repairAdb,
  repairIphones,
  startHeldEmulator,
  TEST_DEVICES_ENV,
  testDevicesFile,
} from "#device-slot";
import { runHeld } from "#slot-run";

const EXIT_USAGE = 2;

const epilogue = `A phone or an emulator runs one Obsidian, with one open vault and one set of plugin builds. One task holds the device from its first write to its last read, and every other session on this Mac waits in that device's queue, in first-in, first-out order. A waiting run never shortens the hold before it, unless it has --give-notice.

Device: ios or android for the first free device of that platform, a part of the name (pixel, iphone, ipad), a serial that status prints, or ${EMULATOR_DEVICE}. The Device Slot holds only a phone that ${testDevicesFile()} lists, as {"<serial>": "<name>"}, and finds it by that name. Only the owner of a phone adds it there: a phone that the list does not name, such as the owner's own phone, is not for tests.

Name one device only when the job needs that device: a run with --device ios starts at once on the iPad while another session holds the iPhone. The run waits in the queue of each device that it can use, takes the first one that is free and leaves the other queues. Of two free devices it takes the iPad before the iPhone, and a phone before the emulator. android can take the Emulator Slot, but not with --measure: a number that the emulator gives does not count.
  pnpm device-slot run --device ios -- node .scratch/check.mjs

The device ${EMULATOR_DEVICE} is the Emulator Slot: the Android emulator ${SERIAL} of an AVD ${AVD}-<key>, which pnpm e2e:mobile also takes. Each Ready Snapshot has its own AVD, so a worktree with another APK, emulator or recipe keeps its snapshot. It runs only inside a hold: run --device ${EMULATOR_DEVICE} passes the Memory Gate, boots it, runs the command, then stops it and waits until it is gone before the next holder gets the slot. Do not start an emulator of a ZotLit AVD outside this command.
  pnpm device-slot run --device ${EMULATOR_DEVICE} -- adb shell getprop ro.build.version.sdk

Hold a device around one job: put the job in one command, a script in .scratch/ or sh -c '…'.
  pnpm device-slot run --device pixel -- node .scratch/check.mjs
A hold covers only its command and the processes that it starts. A script of .agents/skills/obsidian-debug-mobile/scripts that runs outside them exits 5 (NO HOLD), also with the token of the hold, so no call outlives the end of its hold.

Exit codes of run:
  1    the emulator did not start; the message names the cause.
  ${EXIT_DEVICE_UNREACHABLE}   the Mac cannot reach the device; the message names the cause and who repairs it.
  ${EXIT_ADMISSION_BLOCKED}   another session has the device, the Memory Gate stayed closed, or the Memory Guard ended the run; the message names it. Run again later, or give a longer --wait: more than ${formatDuration(MANUAL_HOLD_CAP_MS)} outlasts a hold without --measure.
  ${EXIT_LEASE_ENDED}   the hold ended before the command did: the notice of a run with --give-notice ran out, a hold without --measure reached its cap of ${formatDuration(MANUAL_HOLD_CAP_MS)}, or a --measure command was silent or too long.
  ${EXIT_USAGE}    usage error.
  otherwise the command's code, or 128 plus the signal number.

A hold ends when its command ends or its process is gone. When the command ends, each process that it left running in its process group gets SIGTERM, and SIGKILL ${formatDuration(KILL_AFTER_MS)} later, before the end of the hold. SIGTERM, SIGINT and SIGHUP end the hold: the command's process group gets the signal and SIGKILL ${formatDuration(KILL_AFTER_MS)} later, the emulator stops at once, and the slot is free when both are gone. A hold without --measure ends ${formatDuration(MANUAL_HOLD_CAP_MS)} after its admission at the latest, so a waiting run needs no notice to get past a forgotten one; a run with --give-notice ends it ${formatDuration(NOTICE_MS)} after the notice. With --measure it never yields: each line of output keeps it, ${formatDuration(MEASURE_SILENCE_MS)} of silence ends it, and it lasts ${formatDuration(MAX_LEASE_MS)} at most.

At the end of a hold of a phone, the Device Slot leaves the phone as the hold found it: airplane mode off, the Wi-Fi connected when it was, Obsidian answering, and the tabs of the start open. It prints each state that it repaired, and NOT REPAIRED for one that it could not repair. It also prints NOT REPAIRED with the name of each secret that the hold lost, or with the two vaults when the hold ends in another vault than it began in.

A put of a plugin build (install.mjs put) lasts for its hold: after the command, by each end, and before the phone is free, the Device Slot puts back the old files of each put that its owner does not keep (install.mjs keep). The next hold of the phone does it at its start for a hold that ended with no time for it.

Inside run, ANDROID_SERIAL names the held Android device and PYMOBILEDEVICE3_UDID the held iPhone or iPad, so plain adb and pymobiledevice3 calls reach it.

The history has one line for each hold, and one for each run that left the queue with no device: who it was, its wait, the times of its hold, and how it ended. It names each device, and writes the name for each serial of a listed phone in a command. Only a run from a commit that has the history writes a line, and a waiting run that SIGKILL ended has none. The history is ${HISTORY_FILE} in the state directory: at ${HISTORY_CAP_BYTES / 1024 ** 2} MiB it becomes ${HISTORY_FILE}.1, in place of the one before it. A restart of the Mac can delete it.
  pnpm device-slot history --since 12h --device ios
Its columns: wait is from the first queue to the admission, prep from the admission to the start of the command, command until the command ends, and end until the next run can take the device. A "-" is a step that the hold did not reach or did not record. outcome is the exit code of the command, or:
  lease-ended   the hold reached its cap, its notice ran out, or a --measure command was silent or too long.
  evicted       pnpm device-slot evict ended it, or a waiting run ended it after its Lease.
  released      code that holds the device with no command gave it back.
  unreachable   the link of the device was down, and the run went on to the next device or ended with ${EXIT_DEVICE_UNREACHABLE}.
  holder-gone   the process of the holder was gone before it could free the device. A "~" before the time of the end: it is the last time that the holder was alive, to about 2 s. The idle time until the next run is not in the hold.
  left: …       the run got no device: its deadline came, or it exited with this code while it waited.

Environment:
  ${DEVICE_SLOT_ENV}   the holder's token; inside the command, the scripts in .agents/skills/obsidian-debug-mobile/scripts find the device by it
  ${DEVICE_DIR_ENV}    the state directory (now ${deviceStateDir()})
  ${TEST_DEVICES_ENV}  the list of the phones for tests (now ${testDevicesFile()})`;

function fail(message: string, code: number): never {
  console.error(message);
  process.exit(code);
}

function usage(message: string): never {
  return fail(`device-slot: ${message}`, EXIT_USAGE);
}

function duration(text: string): number {
  try {
    return parseDuration(text);
  } catch (error) {
    return usage((error as Error).message);
  }
}

function failed(error: unknown): never {
  if (
    error instanceof DeviceUnreachableError ||
    error instanceof DesktopSlotBlockedError
  ) {
    return fail(error.message, error.exitCode);
  }
  throw error;
}

await yargs(hideBin(process.argv))
  .scriptName("device-slot")
  .usage("pnpm device-slot <command>")
  .command(
    "status",
    "show each phone and emulator: whether the Mac reaches it, whether Obsidian is in front (Android), who uses it, who waits, and each build that install.mjs keep left on a phone, with its distance from the local origin/next (it fetches nothing)",
    (y) =>
      y.option("json", {
        type: "boolean",
        default: false,
        describe: "print JSON",
      }),
    async ({ json }) => {
      const statuses = await readDeviceStatus();
      console.log(
        json
          ? JSON.stringify(statuses, null, 2)
          : describeDevices(statuses, Temporal.Now.instant().epochMilliseconds),
      );
    },
  )
  .command(
    "run",
    "hold a device around a command: run --device <device> [--measure] [--wait <dur>] [--give-notice] -- <command...>",
    (y) =>
      y
        .option("device", {
          type: "string",
          demandOption: true,
          describe:
            "ios or android for the first free device of the platform, a part of the name, or the serial",
        })
        .option("measure", {
          type: "boolean",
          default: false,
          describe:
            "an unattended measurement: keep the device while others wait",
        })
        .option("wait", {
          type: "string",
          describe: `how long to wait for the device (default ${formatDuration(ADMISSION_DEADLINE_MS)})`,
        })
        .option("give-notice", {
          type: "boolean",
          default: false,
          describe: `end a hold without --measure early: it gets ${formatDuration(NOTICE_MS)} of notice, and then its command ends with ${EXIT_LEASE_ENDED}. Only for a person who asks for the device now`,
        }),
    async (argv) => {
      const command = ((argv["--"] as unknown[] | undefined) ?? []).map(String);
      if (command.length === 0) usage("name the command after --.");
      if (argv.giveNotice && deviceWish(argv.device).kind === "class")
        usage("--give-notice ends the hold of one device: name that device.");
      const waitMs = argv.wait === undefined ? undefined : duration(argv.wait);
      await runHeld({
        command,
        slotName: isEmulatorQuery(argv.device)
          ? "Emulator Slot"
          : "Device Slot",
        outputRenews: argv.measure,
        acquire: (hold) =>
          acquireDeviceSlot(argv.device, {
            ...hold,
            waitMs,
            giveNotice: argv.giveNotice,
            ...(argv.measure
              ? { silenceMs: MEASURE_SILENCE_MS }
              : { manual: true, capMs: MANUAL_HOLD_CAP_MS }),
          }),
        start: async (signal, slot) =>
          holdsEmulator(slot) ? await startHeldEmulator(signal) : undefined,
        settle: (slot) => endDeviceHold(slot),
      }).catch(failed);
    },
  )
  .command(
    "history",
    "show each hold that ended and each run that left with no device, then for each device its busy share and waits, and which devices the runs with --device ios|android got",
    (y) =>
      y
        .option("device", {
          type: "string",
          describe: "ios, android, or a part of the name of a device",
        })
        .option("since", {
          type: "string",
          default: "24h",
          describe: "the runs that ended in this time until now",
        })
        .option("json", {
          type: "boolean",
          default: false,
          describe: "print JSON",
        }),
    async ({ device, since, json }) => {
      const report = reportHistory(await readHistory(deviceStateDir()), {
        now: Temporal.Now.instant().epochMilliseconds,
        sinceMs: duration(since),
        device,
      });
      console.log(
        json
          ? JSON.stringify(report, null, 2)
          : describeHistory(report, Temporal.Now.timeZoneId()),
      );
    },
  )
  .command(
    "evict <holder>",
    "end the hold named by its token or pid: its command and the end step of a phone hold get SIGTERM, and SIGKILL 10 s later, before the device is free; the next hold of a phone does an end that did not finish",
    (y) => y.positional("holder", { type: "string", demandOption: true }),
    async ({ holder }) => {
      const owner = await evictDeviceSlot(holder).catch((error: unknown) =>
        fail((error as Error).message, 1),
      );
      console.log(`Device Slot: ended pid ${owner.pid} (${owner.command}).`);
    },
  )
  .command(
    "repair",
    "attach again an iPhone that usbmuxd dropped and no session holds (it re-enumerates the USB device, as a new plug does), and restart the adb server when it lost a phone that is on the cable; adb restarts only while no session holds an Android device, and gets its port forwards back",
    (y) => y,
    async () => {
      const { iphones, held } = await repairIphones();
      for (const message of held) console.error(`${message}.`);
      const androids = (await repairAdb().catch(failed)).filter(
        ({ platform }) => platform === "android",
      );
      const lost = [...iphones, ...androids].filter(
        (device) => linkProblem(device) !== undefined,
      );
      for (const device of lost) {
        console.error(
          `${device.name} (${device.serial}): ${linkProblem(device)}.`,
        );
      }
      if (lost.length > 0 || held.length > 0)
        process.exit(EXIT_DEVICE_UNREACHABLE);
      console.log(
        "Device Slot: usbmuxd lists every iPhone on the cable, and adb every Android device.",
      );
    },
  )
  .demandCommand(1)
  .parserConfiguration({ "populate--": true })
  .epilogue(epilogue)
  .strict()
  .version(false)
  .wrap(null)
  .fail((message, error) => {
    if (error != null) throw error;
    usage(message);
  })
  .parseAsync();
