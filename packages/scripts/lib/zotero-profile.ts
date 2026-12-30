import type { ChildProcess } from "node:child_process";
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { isErrnoException } from "#errno";

export type ZoteroPrefs = Readonly<Record<string, boolean | number | string>>;

/**
 * The prefs of every Zotero profile that ZotLit makes or starts. They hold in a
 * person's own profile too, so they change nothing but what Zotero shows after
 * an install or an upgrade.
 */
export const ZOTERO_BASELINE_PREFS = {
  // Zotero opens https://www.zotero.org/start in the browser while this is true.
  "extensions.zotero.firstRun2": false,
  "extensions.zotero.showPostUpgradeBanner": false,
} as const satisfies ZoteroPrefs;

const DISPOSABLE_PROFILE_PREFS = {
  "extensions.autoDisableScopes": 0,
  "extensions.zotero.firstRunGuidance": false,
  "extensions.zotero.sync.autoSync": false,
  "extensions.zotero.sync.reminder.setUp.enabled": false,
  "extensions.zotero.sync.reminder.autoSync.enabled": false,
  "extensions.zotero.backup.numBackups": 0,
  "extensions.zotero.automaticScraperUpdates": false,
  "app.update.auto": false,
} as const satisfies ZoteroPrefs;

const DEBUGGER_PREFS = {
  "devtools.chrome.enabled": true,
  "devtools.debugger.remote-enabled": true,
  "devtools.debugger.prompt-connection": false,
  "devtools.debugger.force-local": true,
} as const satisfies ZoteroPrefs;

const USER_JS_HEADER =
  "// ZotLit writes these prefs (packages/scripts/lib/zotero-profile.ts).";

const prefLinePrefix = (name: string) => `user_pref(${JSON.stringify(name)},`;

const prefLines = (prefs: ZoteroPrefs) =>
  Object.entries(prefs).map(
    ([name, value]) => `${prefLinePrefix(name)} ${JSON.stringify(value)});`,
  );

/**
 * Puts the baseline and `prefs` in the profile's `user.js`, which Zotero reads
 * over `prefs.js` at each start, so an upgrade keeps them. Other lines stay.
 */
export function prepareZoteroProfile(
  profileDir: string,
  prefs: ZoteroPrefs = {},
): void {
  mkdirSync(profileDir, { recursive: true });
  const userJs = join(profileDir, "user.js");
  const existing = readIfPresent(userJs);
  const managed = { ...prefs, ...ZOTERO_BASELINE_PREFS };
  const replaced = [
    USER_JS_HEADER,
    ...Object.keys(managed).map(prefLinePrefix),
  ];
  const kept = existing
    .split(/\r?\n/u)
    .filter((line) => !replaced.some((start) => line.trim().startsWith(start)))
    .join("\n")
    .trimEnd();
  const block = [USER_JS_HEADER, ...prefLines(managed)].join("\n");
  const next = `${[kept, block].filter(Boolean).join("\n\n")}\n`;
  if (next !== existing) writeFileSync(userJs, next);
}

/**
 * Makes a disposable profile. `prefs` go to `prefs.js`, where Zotero can change
 * them, and a profile that has a `prefs.js` keeps it.
 */
export function createZoteroProfile(
  profileDir: string,
  prefs: ZoteroPrefs = {},
): void {
  prepareZoteroProfile(profileDir);
  const lines = prefLines({ ...DISPOSABLE_PROFILE_PREFS, ...prefs });
  try {
    writeFileSync(join(profileDir, "prefs.js"), `${lines.join("\n")}\n`, {
      flag: "wx",
    });
  } catch (error) {
    if (!isErrnoException(error, "EEXIST")) throw error;
  }
}

function readIfPresent(path: string): string {
  try {
    return readFileSync(path, "utf-8");
  } catch (error) {
    if (isErrnoException(error, "ENOENT")) return "";
    throw error;
  }
}

export interface ZoteroLaunch {
  binaryPath: string;
  profileDir: string;
  dataDir?: string;
  debuggerPort?: number;
  /**
   * Open the Browser Toolbox.
   * @default false
   */
  devtools?: boolean;
  /**
   * Draw the windows in memory and show none.
   * @default false
   */
  headless?: boolean;
  /** @default false */
  detached?: boolean;
  /** @default "ignore" */
  stdio?: "inherit" | "ignore";
}

export function launchZotero({
  binaryPath,
  profileDir,
  dataDir,
  debuggerPort,
  devtools = false,
  headless = false,
  detached = false,
  stdio = "ignore",
}: ZoteroLaunch): ChildProcess {
  prepareZoteroProfile(
    profileDir,
    debuggerPort === undefined ? {} : DEBUGGER_PREFS,
  );
  const windows = process.platform === "win32";
  const dash = windows ? "-" : "--";
  const args = windows
    ? ["-wait-for-browser", "-profile", profileDir]
    : ["--purgecaches", "--new-instance", "--profile", profileDir];
  if (dataDir !== undefined) {
    args.push(windows ? "-datadir" : "--dataDir", dataDir);
  }
  if (devtools) args.push(`${dash}jsdebugger`);
  if (debuggerPort !== undefined) {
    args.push(`${dash}start-debugger-server=${debuggerPort}`);
  }
  if (process.platform === "darwin") {
    // After a Zotero that a signal ended, macOS holds the next start in a dialog that asks to reopen its windows.
    args.push("-ApplePersistenceIgnoreState", "YES");
  }
  return spawn(binaryPath, args, {
    detached,
    stdio,
    env: {
      ...process.env,
      MOZ_NO_REMOTE: "1",
      ...(headless && { MOZ_HEADLESS: "1" }),
      XPCOM_DEBUG_BREAK: "stack",
      NS_TRACE_MALLOC_DISABLE_STACKS: "1",
    },
  });
}
