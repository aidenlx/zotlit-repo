#!/usr/bin/env node
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";

import { cli, fail, heldDevice, openVault, pageJson, putFiles, RESOURCE_PACK } from "./phone.mjs";

const { values, positionals } = cli({
  usage: "install.mjs put --vault <name> <build folder> | install.mjs restore --vault <name> <plugin id>",
  options: { vault: { type: "string" } },
  positionals: [2, 2],
  help: `
Installs a plugin build in the open vault of the held phone, and puts the old
files back. Run it inside pnpm device-slot run --device pixel|iphone.

  put      <build folder> holds main.js and manifest.json, and styles.css when
           the plugin has one. Build both with
           pnpm exec turbo run build --filter=@zotlit/obsidian --filter=@zotlit/resources
           and give apps/obsidian/dist (ZotLit) or apps/resources/dist (the
           Resource Pack). The plugin id comes from manifest.json.
           The first put keeps the files it replaces as <file>.before-install
           beside the new ones and writes install-backup.json in the plugin
           folder; a later put keeps that first backup. It copies only those
           three files and checks the size of each in the page. Then it loads
           the manifests and enables the plugin, which loads main.js from the
           vault again, so exit 0 means that the new build runs. Builds of one
           version differ only in size: the size lines show which one is in.
           The Resource Pack (${RESOURCE_PACK}) stays disabled: ZotLit reads its
           files. Install it too when the check needs the online library or
           formatted citations: without it the online library reports
           pack-absent.
  restore  puts back the files, and the enabled state, of before the first
           put, enables the plugin again when it was enabled, which loads the
           old main.js, and removes the backup. <plugin id> is the id in
           manifest.json: zotlit, or zotlit-resources.

--vault <name>   the vault you mean. The script refuses to work when Obsidian
                 has another vault open.

The files go in as vault.mjs push puts them: adb push on Android, a server on
the Mac and requestUrl on the iPhone.

Example:
  pnpm device-slot run --device pixel -- node .agents/skills/obsidian-debug-mobile/scripts/install.mjs \\
    put --vault ReaderFloor apps/obsidian/dist

Exit codes: 0 done; 1 a step failed or the open vault is another one (the
message says what to do); 2 usage error; 5 no hold.`,
});

const PLUGIN_FILES = ["main.js", "manifest.json", "styles.css"];
const BACKUP = ".before-install";
const RECORD = "install-backup.json";

const [command, argument] = positionals;
if (!values.vault) fail("--vault <name> is required: name the vault you mean", 2);
if (command !== "put" && command !== "restore") fail("usage: give put <build folder> or restore <plugin id> (--help gives the contract)", 2);
const device = heldDevice();

const PRELUDE = `const a = app.vault.adapter; const dir = app.vault.configDir + "/plugins/" + id; const record = dir + "/${RECORD}";
  const enable = async () => { const errors = []; const native = console.error;
    console.error = (...args) => { errors.push(args.map((x) => (x instanceof Error ? x.name + ": " + x.message : String(x))).join(" ").slice(0, 300)); native(...args); };
    try { return { enabled: await app.plugins.enablePluginAndSave(id), errors }; } finally { console.error = native; } };`;

try {
  const place = await openVault(device, values.vault);
  if (command === "put") {
    const manifest = JSON.parse(await readFile(join(argument, "manifest.json"), "utf8"));
    const id = manifest.id;
    const names = [];
    for (const name of PLUGIN_FILES) if ((await stat(join(argument, name)).catch(() => null))?.isFile()) names.push(name);
    if (!names.includes("main.js")) throw new Error(argument + " has no main.js: build the plugin first");
    const before = await pageJson(device, `(async () => { const id = ${JSON.stringify(id)}; ${PRELUDE}
      const names = ${JSON.stringify(names)};
      const kept = (await a.exists(record)) ? JSON.parse(await a.read(record)) : { at: new Date().toISOString(), dir: await a.exists(dir), enabled: app.plugins.enabledPlugins.has(id), files: {} };
      if (!(await a.exists(dir))) await a.mkdir(dir);
      for (const name of names) if (!(name in kept.files)) { kept.files[name] = await a.exists(dir + "/" + name); if (kept.files[name]) await a.copy(dir + "/" + name, dir + "/" + name + "${BACKUP}"); }
      await a.write(record, JSON.stringify(kept));
      if (app.plugins.enabledPlugins.has(id)) await (id === "${RESOURCE_PACK}" ? app.plugins.disablePluginAndSave(id) : app.plugins.disablePlugin(id));
      return JSON.stringify(kept); })()`);
    const files = names.map((name) => ({ local: join(argument, name), path: place.config + "/plugins/" + id + "/" + name }));
    for (const { path, size } of await putFiles(device, place, files)) console.log(size + " B  " + path);
    const after = await pageJson(device, `(async () => { const id = ${JSON.stringify(id)}; ${PRELUDE}
      await app.plugins.loadManifests();
      const version = app.plugins.manifests[id]?.version ?? null;
      if (id === "${RESOURCE_PACK}") return JSON.stringify({ version, enabled: false, errors: [] });
      return JSON.stringify({ version, ...(await enable()) }); })()`, 120);
    if (after.version !== manifest.version) throw new Error("Obsidian reads version " + after.version + " for " + id + ", the build has " + manifest.version);
    if (id !== RESOURCE_PACK && !after.enabled) throw new Error("Obsidian did not enable " + id + ": " + (after.errors.join("; ") || "no message; are community plugins on?"));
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
} catch (error) {
  fail("install.mjs: " + error.message);
}
