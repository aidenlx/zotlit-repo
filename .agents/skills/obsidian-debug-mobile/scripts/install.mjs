#!/usr/bin/env node
import { WEB_API_URL_KEY } from "@zotlit/plugin-services/obsidian/library-source/storage-keys.ts";
import { DEVICE_HOST } from "@zotlit/scripts/device-slot";
import { readBuildCommit } from "@zotlit/scripts/kept-builds";
import { BACKUP, defineBuilds, holder, keptText, putBuild, RECORD, SWAP_SECONDS } from "./builds.mjs";
import { cli, EXIT_USAGE, fail, folderOfOpenVault, heldDevice, pageJson, PACKS } from "./phone.mjs";

const { values, positionals } = cli({
  usage: "install.mjs put --vault <name> <build folder> | install.mjs keep --vault <name> --reason <text> <plugin id> | install.mjs restore --vault <name> [--end-keep] <plugin id>",
  options: { vault: { type: "string" }, reason: { type: "string" }, "end-keep": { type: "boolean" } },
  positionals: [2, 2],
  help: `
Installs a plugin build in the open vault of the held phone for one hold. It
works for each plugin of the vault: the plugin id comes from manifest.json,
such as zotlit, zotlit-reader, ${PACKS.join(" or ")}.
Run it inside pnpm device-slot run --device <phone>.

A put belongs to the hold that made it. When the hold ends, by the end of its
command, by exit 76 or by a signal, the Device Slot puts the old files back
before it frees the phone. When a hold ends with no time for that, the next
hold of the phone does it at its start. So each hold starts with the builds
that the owner left, and you run no restore.

  put      <build folder> holds main.js and manifest.json, and styles.css when
           the plugin has one. Of ZotLit there are two builds:
           apps/obsidian/dist-dev, after pnpm exec turbo run build:dev
           --filter=@zotlit/obsidian, connects to the simulated Zotero whose
           address the vault has in ${WEB_API_URL_KEY}
           (app.saveLocalStorage). apps/obsidian/dist, the release build,
           connects to the real Zotero always, so put refuses it in a vault
           with that address. Save the address before the put.
           It keeps the files that it replaces as <file>${BACKUP} beside
           the new ones and writes ${RECORD} in the plugin folder, with the
           hold that made the put. A second put in the same hold keeps the
           first backup. Over a build that an ended hold left, put first puts
           the old files back. Over a kept build, put refuses and names its
           owner.
           It copies only those three files and checks the size of each in
           the page. Then it loads the manifests and enables the plugin, which
           loads main.js from the vault again, so exit 0 means that the new
           build runs. Builds of one version differ only in size: the size
           lines show which one is in.
           A pack (${PACKS.join(", ")}) stays disabled: its plugin reads its
           files. Install it before the build of that plugin: without its
           pack, ZotLit or ZotLit Reader starts no feature.
  keep     leaves the build of a put of this hold in the vault after the hold,
           for a trial that the owner asked for. --reason <text> says whose
           trial and why. A later put meets it and stops with that text. It
           records the commit of the worktree that holds the build folder, so
           pnpm device-slot status shows how far the build is behind next.
           Build and keep from the same commit.
  restore  puts back the files, and the enabled state, of before the put now,
           in the hold. It touches only the files of the put: the data and
           the log of the plugin stay. A kept build needs --end-keep: give it
           only when the owner of the trial says that it is over. A build of
           a put from before puts named their hold can be a trial too:
           restore it only when the owner of the vault says that the trial
           is over.

--vault <name>     the vault you mean. The script refuses to work when Obsidian
                   has another vault open.

The files go in as vault.mjs push puts them: over the cable, with adb push on
Android and the file service of iOS on the iPhone. vault.mjs push refuses the
plugins folder, so each build goes in through put.

Example:
  pnpm device-slot run --device pixel -- node .agents/skills/obsidian-debug-mobile/scripts/install.mjs \\
    put --vault ZotLitTest apps/obsidian/dist-dev`,
  exits: {
    0: "done",
    1: "a step failed, the open vault is another one, community plugins are off, or a kept build is there (the message says what to do)",
  },
});

const [command, argument] = positionals;
if (!values.vault) fail("--vault <name> is required: name the vault you mean", EXIT_USAGE);
if (!["put", "keep", "restore"].includes(command)) fail("usage: give put <build folder>, keep <plugin id> or restore <plugin id> (--help gives the contract)", EXIT_USAGE);
if (command === "keep" && !values.reason) fail("keep needs --reason <text>: whose trial the build is for, and why it stays", EXIT_USAGE);
const device = await heldDevice();
const { hold } = device;
const BUILDS = defineBuilds(PACKS);

const place = await folderOfOpenVault(device, { mustBe: values.vault });
if (command === "put") {
  const { id, version, enabled, sizes, at, replaced } = await putBuild(device, place, argument);
  if (replaced) console.log("Put back " + id + " " + (replaced.version ?? "(no plugin)") + " first: the build of " + replaced.at + " by " + holder(replaced.hold) + ", whose hold ended without putting it back.");
  for (const { pathInVault, size } of sizes) console.log(size + " B  " + pathInVault);
  console.log("Installed " + id + " " + version + " in " + values.vault + (enabled ? ", enabled." : ", not enabled.") + " The Device Slot puts the files of " + at + " back when this hold ends.");
} else if (command === "keep") {
  const id = argument;
  const { buildFolder } = await pageJson(device, `(async () => { ${BUILDS} return JSON.stringify({ buildFolder: (await builds.recordOf(${JSON.stringify(id)}))?.buildFolder }); })()`);
  const commit = buildFolder && (await readBuildCommit(buildFolder, DEVICE_HOST.run));
  const result = await pageJson(device, `(async () => { ${BUILDS} const id = ${JSON.stringify(id)}; const hold = ${JSON.stringify(hold)};
    const record = await builds.recordOf(id);
    if (!record) return JSON.stringify({ missing: true });
    if (record.hold?.token !== hold.token) return JSON.stringify({ other: record.hold ?? null });
    record.kept ??= { by: hold.worktree, reason: ${JSON.stringify(values.reason)}, at: new Date().toISOString(), commit: ${JSON.stringify(commit)} };
    await builds.a.write(builds.folder(id) + "/${RECORD}", JSON.stringify(record));
    return JSON.stringify({ kept: record.kept }); })()`);
  if (result.missing) throw new Error("the plugin folder of " + id + " holds no " + RECORD + ": put the build in this hold first");
  if (result.other !== undefined) throw new Error("the build of " + id + " is not a put of this hold (" + holder(result.other) + "): keep only a build that this hold put");
  console.log(id + " in " + values.vault + " stays after this hold: " + keptText(result.kept) + ". A later put stops on it; restore --end-keep ends the trial.");
} else {
  const id = argument;
  const result = await pageJson(device, `(async () => { ${BUILDS} const id = ${JSON.stringify(id)};
    const record = await builds.recordOf(id);
    if (!record) return JSON.stringify({ missing: true });
    if (record.kept && !${Boolean(values["end-keep"])}) return JSON.stringify({ refused: record.kept });
    return JSON.stringify({ kept: record.kept ?? null, ...(await builds.restore(id)) }); })()`, SWAP_SECONDS);
  if (result.missing) throw new Error("the plugin folder of " + id + " holds no " + RECORD + ": no put left a build there");
  if (result.refused) throw new Error(id + " in " + values.vault + " is a kept build (" + keptText(result.refused) + "). Give --end-keep only when the owner of that trial says that it is over");
  console.log("Put back " + id + " " + (result.version ?? "(no plugin)") + " in " + values.vault + (result.enabled ? ", enabled." : ", not enabled.") + (result.kept ? " This ended the trial " + keptText(result.kept) + "." : "") + (result.errors.length ? " Errors: " + result.errors.join("; ") : ""));
}
