#!/usr/bin/env node

import getPort from "get-port";
import type { ChildProcess } from "node:child_process";
import { access, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import { getWorkspaceRoot } from "#package-roots";
import {
  DEFAULT_ZOTERO_VERSION,
  getZoteroBinary,
  installCompanionProxy,
  PAIRED_ZOTERO_ENV,
  resolveZoteroApp,
  ZOTERO_APP_ENV,
} from "#paired-zotero";
import {
  createZoteroProfile,
  launchZotero,
  prepareZoteroProfile,
  ZOTERO_BASELINE_PREFS,
} from "#zotero-profile";
import { openRdpSession } from "#zotero-rdp";

const START_TIMEOUT_MS = 120_000;
const START_POLL_MS = 500;

const workspaceRoot = await getWorkspaceRoot(import.meta.dirname);
const profilesDir = join(workspaceRoot, ".scratch", "zotero-profiles");

async function waitForLibrary(zotero: ChildProcess, port: number) {
  const deadline = performance.now() + START_TIMEOUT_MS;
  let last: unknown;
  while (performance.now() < deadline) {
    if (zotero.exitCode !== null || zotero.signalCode !== null) {
      throw new Error(
        `Zotero stopped at start (${zotero.exitCode ?? zotero.signalCode}).`,
      );
    }
    try {
      using session = await openRdpSession(port);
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

await yargs(hideBin(process.argv))
  .scriptName("pnpm zotero-profile")
  .command(
    "open <name>",
    "start Zotero on its own profile and an empty library, and leave it running",
    (y) =>
      y
        .positional("name", {
          describe:
            "folder of the profile and its data; an old one opens again",
          type: "string",
          demandOption: true,
        })
        .option("addon", {
          describe: "built add-on folder to load, such as dist-dev/addon",
          type: "string",
        }),
    async ({ name, addon }) => {
      const root = join(profilesDir, name);
      const profileDir = join(root, "profile");
      const dataDir = join(root, "data");
      await mkdir(dataDir, { recursive: true });
      createZoteroProfile(profileDir);
      if (addon !== undefined) {
        await installCompanionProxy(profileDir, resolve(addon));
      }
      const debuggerPort = await getPort({ host: "127.0.0.1" });
      const zotero = launchZotero({
        binaryPath: getZoteroBinary(await resolveZoteroApp()),
        profileDir,
        dataDir,
        debuggerPort,
        detached: true,
      });
      zotero.unref();
      const { pid } = zotero;
      if (pid === undefined) throw new Error("Zotero did not start.");
      try {
        await waitForLibrary(zotero, debuggerPort);
      } catch (error) {
        zotero.kill();
        throw error;
      }
      console.log(JSON.stringify({ pid, debuggerPort, profileDir, dataDir }));
    },
  )
  .command(
    "prepare <profile-dir>",
    "give an existing Zotero profile the start prefs in its user.js, for its next start",
    (y) =>
      y.positional("profile-dir", {
        describe: "folder that holds the prefs.js of the profile",
        type: "string",
        demandOption: true,
      }),
    async ({ profileDir }) => {
      const dir = resolve(profileDir);
      await access(join(dir, "prefs.js")).catch(() => {
        throw new Error(`no Zotero profile at ${dir}: it holds no prefs.js.`);
      });
      prepareZoteroProfile(dir);
      console.log(
        `${join(dir, "user.js")} sets ${JSON.stringify(ZOTERO_BASELINE_PREFS)}`,
      );
    },
  )
  .epilogue(
    `open prints one JSON line when the library shows: pid, debuggerPort, profileDir, dataDir.
Evaluate code with: node packages/scripts/scripts/zotero-rdp.ts --port <debuggerPort> 'Zotero.version'
Stop it with: kill <pid>. Profiles are in ${profilesDir}.

It runs Zotero ${DEFAULT_ZOTERO_VERSION}, or Zotero 10 with ${PAIRED_ZOTERO_ENV}=10; set ${ZOTERO_APP_ENV} to run an application folder.
Each profile gets the prefs of packages/scripts/lib/zotero-profile.ts: Zotero opens no start page in the browser and shows no upgrade banner.`,
  )
  .demandCommand(1, 1)
  .strict()
  .version(false)
  .fail((message, error) => {
    console.error(
      `zotero-profile: ${error instanceof Error ? error.message : message}`,
    );
    process.exit(1);
  })
  .parseAsync();
