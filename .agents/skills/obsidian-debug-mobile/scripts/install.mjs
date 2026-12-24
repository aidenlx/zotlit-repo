#!/usr/bin/env node
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";

import { WEB_API_URL_KEY } from "../../../../apps/obsidian/src/obsidian/zotero-reads/storage-keys.ts";
import { BACKUP, defineBuilds, holder, PLUGIN_FILES, RECORD, SWAP_SECONDS } from "./builds.mjs";
import { cli, EXIT_USAGE, fail, folderOfOpenVault, heldDevice, pageJson, putFiles, RESOURCE_PACK } from "./phone.mjs";

const { values, positionals } = cli({
  usage: "install.mjs put --vault <name> <build folder> | install.mjs keep --vault <name> --reason <text> <plugin id> | install.mjs restore --vault <name> [--end-keep] <plugin id>",
  options: { vault: { type: "string" }, reason: { type: "string" }, "end-keep": { type: "boolean" } },
  positionals: [2, 2],
  help: `
Installs a plugin build in the open vault of the held phone for one hold. It
works for each plugin of the vault: the plugin id comes from manifest.json,
such as zotlit, zotlit-reader or ${RESOURCE_PACK}.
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
           The Resource Pack (${RESOURCE_PACK}) stays disabled: ZotLit reads its
           files. Install it too when the check needs the online library or
           formatted citations: without it the online library reports
           pack-absent.
  keep     leaves the build of a put of this hold in the vault after the hold,
           for a trial that the owner asked for. --reason <text> says whose
           trial and why. A later put meets it and stops with that text.
  restore  puts back the files, and the enabled state, of before the put now,
           in the hold. It touches only the files of the put: the data and
           the log of the plugin stay. A kept build needs --end-keep: give it
           only when the owner of the trial says that it is over. A build of
           a put from before puts named their hold can be a trial too:
           restore it only when the owner of the vault says that the trial
           is over.

--vault <name>     the vault you mean. The script refuses to work when Obsidian
                   has another vault open.

The files go in as vault.mjs push puts them: adb push on Android, a server on
the Mac and requestUrl on the iPhone. vault.mjs push refuses the plugins
folder, so each build goes in through put.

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
const BUILDS = defineBuilds(RESOURCE_PACK);
const keptText = (kept) => "kept by " + kept.by + " on " + kept.at + ": " + kept.reason;

const place = await folderOfOpenVault(device, { mustBe: values.vault });
if (command === "put") {
  const manifest = JSON.parse(await readFile(join(argument, "manifest.json"), "utf8"));
  const id = manifest.id;
  const names = [];
  for (const name of PLUGIN_FILES) if ((await stat(join(argument, name)).catch(() => null))?.isFile()) names.push(name);
  if (!names.includes("main.js")) throw new Error(argument + " has no main.js: build the plugin first");
  const onlyRealZotero = id === "zotlit" && !(await readFile(join(argument, "main.js"), "utf8")).includes(WEB_API_URL_KEY);
  const before = await pageJson(device, `(async () => { ${BUILDS} const { a } = builds; const id = ${JSON.stringify(id)}; const hold = ${JSON.stringify(hold)};
    if (!app.plugins.isEnabled()) return JSON.stringify({ pluginsOff: true });
    const simulated = ${onlyRealZotero} && app.loadLocalStorage(${JSON.stringify(WEB_API_URL_KEY)});
    if (simulated) return JSON.stringify({ simulated });
    const dir = builds.folder(id);
    let record = await builds.recordOf(id);
    if (record?.kept) return JSON.stringify({ kept: record.kept });
    if (record && !record.hold) return JSON.stringify({ unknown: record.at });
    let replaced = null;
    if (record && record.hold.token !== hold.token) {
      replaced = { hold: record.hold, at: record.at, ...(await builds.restore(id)) };
      record = null;
    }
    record ??= { at: new Date().toISOString(), dir: await a.exists(dir), enabled: app.plugins.enabledPlugins.has(id), files: {}, hold };
    if (!(await a.exists(dir))) await a.mkdir(dir);
    for (const name of ${JSON.stringify(names)}) {
      if (name in record.files) continue;
      record.files[name] = await a.exists(dir + "/" + name);
      if (record.files[name]) await a.copy(dir + "/" + name, dir + "/" + name + "${BACKUP}");
    }
    await a.write(dir + "/${RECORD}", JSON.stringify(record));
    if (app.plugins.enabledPlugins.has(id)) await (id === "${RESOURCE_PACK}" ? app.plugins.disablePluginAndSave(id) : app.plugins.disablePlugin(id));
    return JSON.stringify({ at: record.at, replaced }); })()`);
  if (before.pluginsOff) throw new Error("community plugins are off in " + values.vault + ": turn them on with eval.mjs and the expression app.plugins.setEnable(true), then run put again");
  if (before.simulated) throw new Error("REFUSED: " + argument + " is a release build, which ignores the simulated Zotero of " + values.vault + " (" + before.simulated + ") and connects to the real one. Put a development build: run pnpm exec turbo run build:dev --filter=@zotlit/obsidian, then put apps/obsidian/dist-dev");
  if (before.kept) throw new Error(id + " in " + values.vault + " holds a build that its owner keeps for a trial (" + keptText(before.kept) + "). Ask that owner before you change it. When the trial is over, the owner, or you on the owner's word, runs install.mjs restore --vault " + values.vault + " --end-keep " + id);
  if (before.unknown) throw new Error(id + " in " + values.vault + " holds a build of a put of " + before.unknown + ", from before puts named their hold. It can be a trial that the owner of the vault keeps: then its backup holds the release of before the trial, and a restore removes the trial build. Stop, and ask the owner of the vault. Run install.mjs restore --vault " + values.vault + " " + id + " only when the owner says that the trial is over");
  if (before.replaced) console.log("Put back " + id + " " + (before.replaced.version ?? "(no plugin)") + " first: the build of " + before.replaced.at + " by " + holder(before.replaced.hold) + ", whose hold ended without putting it back.");
  const files = names.map((name) => ({ local: join(argument, name), pathInVault: place.config + "/plugins/" + id + "/" + name }));
  for (const { pathInVault, size } of await putFiles(device, place, files)) console.log(size + " B  " + pathInVault);
  const after = await pageJson(device, `(async () => { ${BUILDS} const id = ${JSON.stringify(id)};
    await app.plugins.loadManifests();
    const version = app.plugins.manifests[id]?.version ?? null;
    if (id === "${RESOURCE_PACK}") return JSON.stringify({ version, enabled: false, errors: [] });
    return JSON.stringify({ version, ...(await builds.enable(id)) }); })()`, SWAP_SECONDS);
  if (after.version !== manifest.version) throw new Error("Obsidian reads version " + after.version + " for " + id + ", the build has " + manifest.version);
  if (id !== RESOURCE_PACK && !after.enabled) throw new Error("Obsidian did not enable " + id + ": " + (after.errors.join("; ") || "it logged nothing to console.error"));
  console.log("Installed " + id + " " + after.version + " in " + values.vault + (id === RESOURCE_PACK ? ", not enabled." : ", enabled.") + " The Device Slot puts the files of " + before.at + " back when this hold ends.");
} else if (command === "keep") {
  const id = argument;
  const result = await pageJson(device, `(async () => { ${BUILDS} const id = ${JSON.stringify(id)}; const hold = ${JSON.stringify(hold)};
    const record = await builds.recordOf(id);
    if (!record) return JSON.stringify({ missing: true });
    if (record.hold?.token !== hold.token) return JSON.stringify({ other: record.hold ?? null });
    record.kept ??= { by: hold.worktree, reason: ${JSON.stringify(values.reason)}, at: new Date().toISOString() };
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
