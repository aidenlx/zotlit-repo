#!/usr/bin/env node
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";

import { cli, EXIT_USAGE, fail, folderOfOpenVault, heldDevice, pageJson, putFiles, RESOURCE_PACK } from "./phone.mjs";

const { values, positionals } = cli({
  usage: "install.mjs put --vault <name> [--replace-backup] <build folder> | install.mjs restore --vault <name> <plugin id>",
  options: { vault: { type: "string" }, "replace-backup": { type: "boolean" } },
  positionals: [2, 2],
  help: `
Installs a plugin build in the open vault of the held phone, and puts the old
files back. It works for each plugin of the vault: the plugin id comes from
manifest.json, such as zotlit, zotlit-reader or ${RESOURCE_PACK}.
Run it inside pnpm device-slot run --device pixel|iphone.

  put      <build folder> holds main.js and manifest.json, and styles.css when
           the plugin has one, for example apps/obsidian/dist (ZotLit) or
           apps/resources/dist (the Resource Pack) after
           pnpm exec turbo run build --filter=@zotlit/obsidian --filter=@zotlit/resources.
           It keeps the files that it replaces as <file>.before-install beside
           the new ones and writes install-backup.json in the plugin folder.
           When install-backup.json is there already, from an earlier put of
           this or another session, put refuses: run restore first to put that
           build back, or add --replace-backup to delete that backup and keep
           the files that are there now in its place.
           It copies only those three files and checks the size of each in
           the page. Then it loads the manifests and enables the plugin, which
           loads main.js from the vault again, so exit 0 means that the new
           build runs. Builds of one version differ only in size: the size
           lines show which one is in.
           The Resource Pack (${RESOURCE_PACK}) stays disabled: ZotLit reads its
           files. Install it too when the check needs the online library or
           formatted citations: without it the online library reports
           pack-absent.
  restore  puts back the files, and the enabled state, of before the put,
           enables the plugin again when it was enabled, which loads the old
           main.js, and removes the backup. <plugin id> is the id in
           manifest.json.

--vault <name>     the vault you mean. The script refuses to work when Obsidian
                   has another vault open.
--replace-backup   put only: delete the backup of an earlier put first.

The files go in as vault.mjs push puts them: adb push on Android, a server on
the Mac and requestUrl on the iPhone.

Example:
  pnpm device-slot run --device pixel -- node .agents/skills/obsidian-debug-mobile/scripts/install.mjs \\
    put --vault ReaderFloor apps/obsidian/dist`,
  exits: {
    0: "done",
    1: "a step failed, the open vault is another one, community plugins are off, or a backup of an earlier put is there (the message says what to do)",
  },
});

const PLUGIN_FILES = ["main.js", "manifest.json", "styles.css"];
const BACKUP = ".before-install";
const RECORD = "install-backup.json";

const [command, argument] = positionals;
if (!values.vault) fail("--vault <name> is required: name the vault you mean", EXIT_USAGE);
if (command !== "put" && command !== "restore") fail("usage: give put <build folder> or restore <plugin id> (--help gives the contract)", EXIT_USAGE);
const device = await heldDevice();

const PRELUDE = `const a = app.vault.adapter; const dir = app.vault.configDir + "/plugins/" + id; const record = dir + "/${RECORD}";
  const enable = async () => { const errors = []; const native = console.error;
    console.error = (...args) => { errors.push(args.map((x) => (x instanceof Error ? x.name + ": " + x.message : String(x))).join(" ").slice(0, 300)); native(...args); };
    try { return { enabled: await app.plugins.enablePluginAndSave(id), errors }; } finally { console.error = native; } };`;

const place = await folderOfOpenVault(device, { mustBe: values.vault });
if (command === "put") {
  const manifest = JSON.parse(await readFile(join(argument, "manifest.json"), "utf8"));
  const id = manifest.id;
  const names = [];
  for (const name of PLUGIN_FILES) if ((await stat(join(argument, name)).catch(() => null))?.isFile()) names.push(name);
  if (!names.includes("main.js")) throw new Error(argument + " has no main.js: build the plugin first");
  const before = await pageJson(device, `(async () => { const id = ${JSON.stringify(id)}; ${PRELUDE}
    if (!app.plugins.isEnabled()) return JSON.stringify({ pluginsOff: true });
    if (await a.exists(record)) {
      const earlier = JSON.parse(await a.read(record));
      if (!${Boolean(values["replace-backup"])}) return JSON.stringify({ earlier: earlier.at });
      for (const [name, had] of Object.entries(earlier.files)) if (had && (await a.exists(dir + "/" + name + "${BACKUP}"))) await a.remove(dir + "/" + name + "${BACKUP}");
      await a.remove(record);
    }
    const kept = { at: new Date().toISOString(), dir: await a.exists(dir), enabled: app.plugins.enabledPlugins.has(id), files: {} };
    if (!kept.dir) await a.mkdir(dir);
    for (const name of ${JSON.stringify(names)}) { kept.files[name] = await a.exists(dir + "/" + name); if (kept.files[name]) await a.copy(dir + "/" + name, dir + "/" + name + "${BACKUP}"); }
    await a.write(record, JSON.stringify(kept));
    if (app.plugins.enabledPlugins.has(id)) await (id === "${RESOURCE_PACK}" ? app.plugins.disablePluginAndSave(id) : app.plugins.disablePlugin(id));
    return JSON.stringify(kept); })()`);
  if (before.pluginsOff) throw new Error("community plugins are off in " + values.vault + ": turn them on with eval.mjs and the expression app.plugins.setEnable(true), then run put again");
  if (before.earlier) throw new Error(id + " in " + values.vault + " holds the backup of an earlier put, of " + before.earlier + ", maybe of another session. Run install.mjs restore --vault " + values.vault + " " + id + " first to put that build back, or run put again with --replace-backup to delete that backup and keep the files that are there now in its place");
  const files = names.map((name) => ({ local: join(argument, name), pathInVault: place.config + "/plugins/" + id + "/" + name }));
  for (const { pathInVault, size } of await putFiles(device, place, files)) console.log(size + " B  " + pathInVault);
  const after = await pageJson(device, `(async () => { const id = ${JSON.stringify(id)}; ${PRELUDE}
    await app.plugins.loadManifests();
    const version = app.plugins.manifests[id]?.version ?? null;
    if (id === "${RESOURCE_PACK}") return JSON.stringify({ version, enabled: false, errors: [] });
    return JSON.stringify({ version, ...(await enable()) }); })()`, 120);
  if (after.version !== manifest.version) throw new Error("Obsidian reads version " + after.version + " for " + id + ", the build has " + manifest.version);
  if (id !== RESOURCE_PACK && !after.enabled) throw new Error("Obsidian did not enable " + id + ": " + (after.errors.join("; ") || "it logged nothing to console.error"));
  console.log("Installed " + id + " " + after.version + " in " + values.vault + (id === RESOURCE_PACK ? ", not enabled." : ", enabled.") + " The files that it replaced are beside it as *" + BACKUP + " (backup of " + before.at + ").");
  console.log("The build stays after your hold. Before you end the hold, put the old build back (install.mjs restore --vault " + values.vault + " " + id + "), or tell the other sessions that use " + values.vault + " through rex.");
} else {
  const id = argument;
  const result = await pageJson(device, `(async () => { const id = ${JSON.stringify(id)}; ${PRELUDE}
    if (!(await a.exists(record))) return JSON.stringify({ missing: true });
    const kept = JSON.parse(await a.read(record));
    if (app.plugins.enabledPlugins.has(id)) await app.plugins.disablePlugin(id);
    for (const [name, had] of Object.entries(kept.files)) {
      const path = dir + "/" + name;
      if (await a.exists(path)) await a.remove(path);
      if (had) await a.rename(path + "${BACKUP}", path);
    }
    await a.remove(record);
    if (!kept.dir) await a.rmdir(dir, true);
    await app.plugins.loadManifests();
    const version = app.plugins.manifests[id]?.version ?? null;
    if (kept.enabled) return JSON.stringify({ version, ...(await enable()) });
    if (app.plugins.enabledPlugins.has(id)) await app.plugins.disablePluginAndSave(id);
    return JSON.stringify({ version, enabled: false, errors: [] }); })()`, 120);
  if (result.missing) throw new Error("the plugin folder of " + id + " holds no " + RECORD + ": install.mjs put made no backup there");
  console.log("Put back " + id + " " + (result.version ?? "(no plugin)") + " in " + values.vault + (result.enabled ? ", enabled." : ", not enabled.") + (result.errors.length ? " Errors: " + result.errors.join("; ") : ""));
}
