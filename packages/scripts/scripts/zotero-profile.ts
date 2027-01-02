#!/usr/bin/env node

import { access } from "node:fs/promises";
import { join, resolve } from "node:path";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import { getWorkspaceRoot } from "#package-roots";
import {
  DEFAULT_ZOTERO_VERSION,
  PAIRED_ZOTERO_ENV,
  ZOTERO_APP_ENV,
} from "#paired-zotero";
import { prepareZoteroProfile, ZOTERO_BASELINE_PREFS } from "#zotero-profile";
import { startZotero } from "#zotero-start";

const workspaceRoot = await getWorkspaceRoot(import.meta.dirname);
const profilesDir = join(workspaceRoot, ".scratch", "zotero-profiles");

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
      const { zotero, ...started } = await startZotero(
        join(profilesDir, name),
        {
          addonDir: addon,
          detached: true,
        },
      );
      zotero.unref();
      console.log(JSON.stringify({ pid: zotero.pid, ...started }));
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

It runs Zotero ${DEFAULT_ZOTERO_VERSION}, or Zotero 10 or 9 with ${PAIRED_ZOTERO_ENV}=10 or 9; set ${ZOTERO_APP_ENV} to run an application folder.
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
