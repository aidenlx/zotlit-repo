import { readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";

import { WEB_API_URL_KEY } from "@zotlit/plugin-services/obsidian/library-source/storage-keys.ts";
import { pageJson, putFiles, PACKS } from "./phone.mjs";

export const PLUGIN_FILES = ["main.js", "manifest.json", "styles.css"];
export const RECORD = "install-backup.json";
export const BACKUP = ".before-install";
/** The page time of a put, a restore or a put-back of a build: each disables the plugin, writes its files and enables it again. */
export const SWAP_SECONDS = 120;

/**
 * Runs in the Obsidian page. Each put keeps the files that it replaced as
 * <file>.before-install and writes install-backup.json in the plugin folder:
 * { at, folder, dir, enabled, files: { <name>: <it was there> }, hold, kept? }.
 * folder is the build folder on the Mac.
 * dir and enabled tell whether the plugin folder was there and the plugin
 * was enabled before the put. hold names the Device Slot hold that made the
 * put; kept, when the owner asked to leave the build after its hold, says
 * who and why, and the commit of the worktree of folder at that time.
 */
function pageBuilds(RECORD, BACKUP, PACKS) {
  const a = app.vault.adapter;
  const plugins = app.vault.configDir + "/plugins";
  const folder = (id) => plugins + "/" + id;
  const recordOf = async (id) => {
    const path = folder(id) + "/" + RECORD;
    return (await a.exists(path)) ? JSON.parse(await a.read(path)) : null;
  };
  const enable = async (id) => {
    const errors = [];
    const native = console.error;
    console.error = (...args) => {
      errors.push(args.map((x) => (x instanceof Error ? x.name + ": " + x.message : String(x))).join(" ").slice(0, 300));
      native(...args);
    };
    try {
      return { enabled: await app.plugins.enablePluginAndSave(id), errors };
    } finally {
      console.error = native;
    }
  };
  /** It touches only the files of the put, so the plugin's data and log stay. */
  const restore = async (id) => {
    const dir = folder(id);
    const record = await recordOf(id);
    if (app.plugins.enabledPlugins.has(id)) await app.plugins.disablePlugin(id);
    for (const [name, had] of Object.entries(record.files)) {
      const path = dir + "/" + name;
      if (await a.exists(path)) await a.remove(path);
      if (had) await a.rename(path + BACKUP, path);
    }
    await a.remove(dir + "/" + RECORD);
    const rest = await a.list(dir);
    if (!record.dir && rest.files.length === 0 && rest.folders.length === 0) await a.rmdir(dir, false);
    await app.plugins.loadManifests();
    const version = app.plugins.manifests[id]?.version ?? null;
    if (record.enabled && !PACKS.includes(id)) return { version, ...(await enable(id)) };
    if (app.plugins.enabledPlugins.has(id)) await app.plugins.disablePluginAndSave(id);
    return { version, enabled: false, errors: [] };
  };
  const puts = async () => {
    const found = [];
    for (const path of (await a.exists(plugins)) ? (await a.list(plugins)).folders : []) {
      const id = path.split("/").pop();
      const record = await recordOf(id);
      if (record) found.push({ id, record });
    }
    return found;
  };
  return { a, folder, recordOf, enable, restore, puts };
}

export function defineBuilds(PACKS) {
  return `const builds = (${pageBuilds})(${JSON.stringify(RECORD)}, ${JSON.stringify(BACKUP)}, ${JSON.stringify(PACKS)});`;
}

export function holder(hold) {
  return hold ? "pid " + hold.pid + " (" + hold.command + ") in " + hold.worktree : "a put from before puts named their hold";
}

export const keptText = (kept) => "kept by " + kept.by + " on " + kept.at + ": " + kept.reason;

/** Puts the build of a folder of the Mac in the open vault, for this hold, and enables it. */
export async function putBuild(device, place, folder) {
  const BUILDS = defineBuilds(PACKS);
  const manifest = JSON.parse(await readFile(join(folder, "manifest.json"), "utf8"));
  const id = manifest.id;
  const names = [];
  for (const name of PLUGIN_FILES) if ((await stat(join(folder, name)).catch(() => null))?.isFile()) names.push(name);
  if (!names.includes("main.js")) throw new Error(folder + " has no main.js: build the plugin first");
  const onlyRealZotero = id === "zotlit" && !(await readFile(join(folder, "main.js"), "utf8")).includes(WEB_API_URL_KEY);
  const before = await pageJson(device, `(async () => { ${BUILDS} const { a } = builds; const id = ${JSON.stringify(id)}; const hold = ${JSON.stringify(device.hold)};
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
    record.folder = ${JSON.stringify(resolve(folder))};
    if (!(await a.exists(dir))) await a.mkdir(dir);
    for (const name of ${JSON.stringify(names)}) {
      if (name in record.files) continue;
      record.files[name] = await a.exists(dir + "/" + name);
      if (record.files[name]) await a.copy(dir + "/" + name, dir + "/" + name + "${BACKUP}");
    }
    await a.write(dir + "/${RECORD}", JSON.stringify(record));
    if (app.plugins.enabledPlugins.has(id)) await (${PACKS.includes(id)} ? app.plugins.disablePluginAndSave(id) : app.plugins.disablePlugin(id));
    return JSON.stringify({ at: record.at, replaced }); })()`);
  if (before.pluginsOff) throw new Error("community plugins are off in " + place.vault + ": turn them on with eval.mjs and the expression app.plugins.setEnable(true), then run put again");
  if (before.simulated) throw new Error("REFUSED: " + folder + " is a release build, which ignores the simulated Zotero of " + place.vault + " (" + before.simulated + ") and connects to the real one. Put a development build: run pnpm exec turbo run build:dev --filter=@zotlit/obsidian, then put apps/obsidian/dist-dev");
  if (before.kept) throw new Error(id + " in " + place.vault + " holds a build that its owner keeps for a trial (" + keptText(before.kept) + "). Ask that owner before you change it. When the trial is over, the owner, or you on the owner's word, runs install.mjs restore --vault " + place.vault + " --end-keep " + id);
  if (before.unknown) throw new Error(id + " in " + place.vault + " holds a build of a put of " + before.unknown + ", from before puts named their hold. It can be a trial that the owner of the vault keeps: then its backup holds the release of before the trial, and a restore removes the trial build. Stop, and ask the owner of the vault. Run install.mjs restore --vault " + place.vault + " " + id + " only when the owner says that the trial is over");
  const files = names.map((name) => ({ local: join(folder, name), pathInVault: place.config + "/plugins/" + id + "/" + name }));
  const sizes = await putFiles(device, place, files);
  const after = await pageJson(device, `(async () => { ${BUILDS} const id = ${JSON.stringify(id)};
    await app.plugins.loadManifests();
    const version = app.plugins.manifests[id]?.version ?? null;
    if (${PACKS.includes(id)}) return JSON.stringify({ version, enabled: false, errors: [] });
    return JSON.stringify({ version, ...(await builds.enable(id)) }); })()`, SWAP_SECONDS);
  if (after.version !== manifest.version) throw new Error("Obsidian reads version " + after.version + " for " + id + ", the build has " + manifest.version);
  if (!PACKS.includes(id) && !after.enabled) throw new Error("Obsidian did not enable " + id + ": " + (after.errors.join("; ") || "it logged nothing to console.error"));
  return { id, version: after.version, enabled: after.enabled, sizes, at: before.at, replaced: before.replaced };
}
