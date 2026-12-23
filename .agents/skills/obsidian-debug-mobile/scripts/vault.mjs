#!/usr/bin/env node
import { readdir, stat } from "node:fs/promises";
import { join, relative } from "node:path";

import { cli, EXIT_USAGE, fail, folderOfOpenVault, heldDevice, putFiles, vaultPath } from "./phone.mjs";

const { values, positionals } = cli({
  usage: "vault.mjs path --vault <name> | vault.mjs push --vault <name> <local file or folder> <path in the vault>",
  options: { vault: { type: "string" } },
  positionals: [1, 3],
  help: `
Finds the folder of the vault that Obsidian has open on the held phone, and
puts files in it. Run it inside pnpm device-slot run --device pixel|iphone|ipad.

  path   prints the folder. It comes from the page (app.vault.adapter.fs.uri
         and basePath), not from a guess: on the Pixel a vault made in app
         storage is /storage/emulated/0/Android/data/md.obsidian/files/<vault>
         (/storage/emulated/0 is /sdcard), and /sdcard/Documents/<vault> is
         another folder that Obsidian does not open.
  push   copies a file, or each file of a folder, to <path in the vault>, then
         checks the size that the page reads for each file. It refuses a path
         in the plugins folder of the vault: install.mjs puts plugin builds.
         Android: adb push into the folder. iPhone: the page fetches each file
         with requestUrl from a server on the Mac and writes it with
         writeBinary; a file over 96 MiB is refused, since requestUrl ends
         Obsidian near 144 MiB.

--vault <name>   the vault you mean. The script refuses to work when Obsidian
                 has another vault open.

Example:
  pnpm device-slot run --device pixel -- node .agents/skills/obsidian-debug-mobile/scripts/vault.mjs \\
    push --vault ReaderFloor .scratch/papers papers`,
  exits: {
    0: "done",
    1: "a step failed, or the open vault is another one (the message says what to do)",
  },
});

const [command, local, target] = positionals;
if (!values.vault) fail("--vault <name> is required: name the vault you mean", EXIT_USAGE);
const isPath = command === "path" && positionals.length === 1;
if (!isPath && !(command === "push" && positionals.length === 3)) fail("usage: give path, or push <local> <path in the vault> (--help gives the contract)", EXIT_USAGE);
const device = await heldDevice();
const place = await folderOfOpenVault(device, { mustBe: values.vault });
if (isPath) {
  console.log(place.folder);
} else {
  const into = vaultPath(target);
  const info = await stat(local);
  const files = info.isDirectory()
    ? (await readdir(local, { recursive: true, withFileTypes: true }))
        .filter((each) => each.isFile())
        .map((each) => {
          const path = join(each.parentPath, each.name);
          return { local: path, pathInVault: into + "/" + relative(local, path) };
        })
    : [{ local, pathInVault: into }];
  const plugins = place.config + "/plugins/";
  const build = files.find(({ pathInVault }) => pathInVault.startsWith(plugins));
  if (build) fail(build.pathInVault + " is in the plugins folder. Put a plugin build with install.mjs put: it records the hold, and the Device Slot puts the old files back when the hold ends", EXIT_USAGE);
  for (const { pathInVault, size } of await putFiles(device, place, files)) console.log(size + " B  " + pathInVault);
  console.log(files.length + " file(s) in " + place.folder);
}
