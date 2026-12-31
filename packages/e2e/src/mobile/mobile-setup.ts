import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { TestProject } from "vitest/node";

import { ANDROID_JOURNEYS } from "@zotlit/config/focused-run";
import { regex } from "@zotlit/config/regex";
import {
  obsidianApk,
  OBSIDIAN_PACKAGE,
  SERIAL,
  startEmulator,
} from "@zotlit/scripts/android-emulator";
import {
  acquireEmulatorSlot,
  reportEmulatorProgress,
} from "@zotlit/scripts/device-slot";

import { adb } from "./android.ts";

import { holdDevice } from "#device-hold.ts";
import { prepareDeviceJourneys } from "#device-journeys.ts";
import { OBSIDIAN_APK_SHA256, OBSIDIAN_VERSION } from "#obsidian-version.ts";
import { e2eResultsDir } from "#results-dir.ts";
import { WALK_ENV } from "#walk/walk-mode.ts";

const root = resolve(import.meta.dirname, "../../../..");

async function recordVersions(evidence: string) {
  const floor = (
    JSON.parse(
      await readFile(join(root, "apps/obsidian/package.json"), "utf8"),
    ) as { obsidian: { mobileFloor: { androidWebView: string } } }
  ).obsidian.mobileFloor.androidWebView;
  const versionOf = async (pkg: string) =>
    regex("versionName=(\\S+)").exec(
      await adb(["shell", "dumpsys", "package", pkg]),
    )?.[1] ?? "";
  const versions = {
    android: (
      await adb(["shell", "getprop", "ro.build.version.release"])
    ).trim(),
    webView:
      regex(
        "Current WebView package \\(name, version\\): \\(\\S+, (\\S+)\\)",
      ).exec(await adb(["shell", "dumpsys", "webviewupdate"]))?.[1] ?? "",
    chrome: await versionOf("com.android.chrome"),
    obsidian: await versionOf(OBSIDIAN_PACKAGE),
  };
  await writeFile(
    join(evidence, "android.json"),
    `${JSON.stringify(versions, null, 2)}\n`,
  );
  if (versions.webView.split(".")[0] !== floor)
    throw new Error(
      `The emulator has WebView ${versions.webView}; the Mobile floor is ${floor}`,
    );
}

/**
 * Takes the Emulator Slot, so this run and a hand hold of the emulator wait
 * in one queue, and passes the Memory Gate in it.
 */
export async function holdEmulator(evidence: string) {
  return holdDevice({
    command: ANDROID_JOURNEYS.command,
    device: "emulator",
    slotName: "Emulator Slot",
    acquire: acquireEmulatorSlot,
    start: async (signal) =>
      startEmulator({
        apk: await obsidianApk({
          version: OBSIDIAN_VERSION,
          sha256: OBSIDIAN_APK_SHA256,
        }),
        logFile: join(evidence, "emulator.log"),
        signal,
      }),
  });
}

export default async function setup(project: TestProject) {
  await prepareDeviceJourneys(project, {
    runner: ANDROID_JOURNEYS,
    held: Boolean(process.env[WALK_ENV]),
    task: [
      "build:dev",
      "--filter=@zotlit/obsidian",
      "--filter=@zotlit/reader",
      "--filter=@zotlit/resources",
      "--filter=@zotlit/reader-pack",
    ],
  });
  const evidence = e2eResultsDir();
  await mkdir(evidence, { recursive: true });
  const hold = await holdEmulator(evidence);
  await hold.started.catch(async (error: unknown) => {
    await hold.end();
    throw error;
  });
  reportEmulatorProgress("the emulator booted");
  const teardown = async () => {
    const forwards = await adb(["forward", "--list"]).catch(() => "");
    for (const line of forwards.split("\n")) {
      const [serial, local] = line.trim().split(" ");
      if (serial === SERIAL && local)
        await adb(["forward", "--remove", local]).catch(() => undefined);
    }
    await adb(["reverse", "--remove-all"]).catch(() => undefined);
    await hold.end();
  };
  try {
    await recordVersions(evidence);
    // `reverse` binds the port of a stand-in, a free port of the Mac from 49152, on the phone too. By default Android gives outgoing connections ports up to 60999, and a bind to one of these fails.
    await adb([
      "shell",
      "su 0 sh -c 'echo 32768 49151 > /proc/sys/net/ipv4/ip_local_port_range'",
    ]);
    // Obsidian's page reads this at its start: off, a typed secret shows no last character.
    await adb(["shell", "settings", "put", "system", "show_password", "0"]);
  } catch (error) {
    await teardown();
    throw error;
  }
  return teardown;
}
