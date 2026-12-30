import type { ZoteroLaunch, ZoteroPrefs } from "#zotero-profile";
import getPort from "get-port";
import type { ChildProcess } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import {
  getZoteroBinary,
  installCompanionProxy,
  resolveZoteroApp,
} from "#paired-zotero";
import { createZoteroProfile, launchZotero } from "#zotero-profile";
import { openRdpSession } from "#zotero-rdp";

const START_TIMEOUT_MS = 120_000;
const START_POLL_MS = 500;

async function waitForLibrary(
  zotero: ChildProcess,
  debuggerPort: number,
): Promise<void> {
  const deadline = performance.now() + START_TIMEOUT_MS;
  let last: unknown;
  while (performance.now() < deadline) {
    if (zotero.exitCode !== null || zotero.signalCode !== null) {
      throw new Error(
        `Zotero stopped at start (${zotero.exitCode ?? zotero.signalCode}).`,
      );
    }
    try {
      using session = await openRdpSession(debuggerPort);
      const { result } = await session.evaluateAsync(
        "Zotero.uiReadyPromise.then(() => true)",
      );
      if (result === "true") return;
      last = result;
    } catch (error) {
      last = error;
    }
    await delay(START_POLL_MS);
  }
  throw new Error(
    `Zotero showed no library within ${START_TIMEOUT_MS / 1000} seconds: ${String(last)}`,
  );
}

export interface StartedZotero {
  zotero: ChildProcess;
  debuggerPort: number;
  profileDir: string;
  dataDir: string;
}

/** Starts Zotero on the profile and the library in `root`, and waits until it shows the library. */
export async function startZotero(
  root: string,
  {
    addonDir,
    prefs,
    ...launch
  }: {
    addonDir?: string;
    prefs?: ZoteroPrefs;
  } & Pick<ZoteroLaunch, "detached" | "headless"> = {},
): Promise<StartedZotero> {
  const profileDir = join(root, "profile");
  const dataDir = join(root, "data");
  await mkdir(dataDir, { recursive: true });
  createZoteroProfile(profileDir, prefs);
  if (addonDir !== undefined) await installCompanionProxy(profileDir, addonDir);
  const debuggerPort = await getPort({ host: "127.0.0.1" });
  const zotero = launchZotero({
    binaryPath: getZoteroBinary(await resolveZoteroApp()),
    profileDir,
    dataDir,
    debuggerPort,
    ...launch,
  });
  try {
    await waitForLibrary(zotero, debuggerPort);
  } catch (error) {
    zotero.kill();
    throw error;
  }
  return { zotero, debuggerPort, profileDir, dataDir };
}
