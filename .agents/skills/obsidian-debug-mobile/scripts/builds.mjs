/** The builds that install.mjs puts in a vault: their record, and the page code that puts the old files back. */

export const PLUGIN_FILES = ["main.js", "manifest.json", "styles.css"];
export const RECORD = "install-backup.json";
export const BACKUP = ".before-install";
/** The page time of a put, a restore or a put-back of a build: each disables the plugin, writes its files and enables it again. */
export const SWAP_SECONDS = 120;

/**
 * Runs in the Obsidian page. Each put keeps the files that it replaced as
 * <file>.before-install and writes install-backup.json in the plugin folder:
 * { at, dir, enabled, files: { <name>: <it was there> }, hold, kept? }.
 * hold names the Device Slot hold that made the put; kept, when the owner
 * asked to leave the build after its hold, says who and why.
 */
function pageBuilds(RECORD, BACKUP, RESOURCE_PACK) {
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
  /** Puts back the files and the enabled state of before the put. It touches only the files of the put, so the plugin's data and log stay. */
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
    if (record.enabled && id !== RESOURCE_PACK) return { version, ...(await enable(id)) };
    if (app.plugins.enabledPlugins.has(id)) await app.plugins.disablePluginAndSave(id);
    return { version, enabled: false, errors: [] };
  };
  /** Each plugin folder of the open vault that holds the record of a put. */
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

/** Page code that defines builds, the helpers of pageBuilds. */
export function withBuilds(RESOURCE_PACK) {
  return `const builds = (${pageBuilds})(${JSON.stringify(RECORD)}, ${JSON.stringify(BACKUP)}, ${JSON.stringify(RESOURCE_PACK)});`;
}

/** The text that names a hold in a message: pid, command and worktree (with the session). */
export function holder(hold) {
  return hold ? "pid " + hold.pid + " (" + hold.command + ") in " + hold.worktree : "a put from before puts named their hold";
}
