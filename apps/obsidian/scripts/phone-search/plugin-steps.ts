export interface PluginStepNames {
  readonly searchIndex: string;
  readonly ready: string;
  readonly status: string;
  readonly removeRow: string;
  readonly removeAction: string;
  readonly pack: string;
}

export interface PluginStepArgs {
  readonly vault: string;
  readonly base: string;
  readonly secret: string;
  readonly names: PluginStepNames;
}

export type PluginStep =
  | { readonly step: "install"; readonly key: string }
  | { readonly step: "read" }
  | { readonly step: "search"; readonly queries: readonly string[] }
  | { readonly step: "remove" }
  | { readonly step: "link" }
  | { readonly step: "restore" };

export const BACKUP = "zotlit-phone-pass-backup";
export const PLUGINS = ["zotlit", "zotlit-resources"] as const;
export const SERVED = {
  zotlit: ["main.js", "manifest.json", "styles.css"],
  "zotlit-resources": ["main.js", "manifest.json"],
} as const;
export const RECORDS = [
  "zotlit-library-source",
  "zotlit-zotero-web-api-key-secret",
  "zotlit-zotero-web-api-url",
  "zotlit-online-library-account",
  "zotlit-online-library-removal",
] as const;

const PRELUDE = String.raw`
  const a = app.vault.adapter;
  const plugins = app.vault.configDir + "/plugins";
  const backup = app.vault.configDir + "/" + BACKUP;
  if (app.vault.getName() !== ARGS.vault)
    throw new Error("Obsidian shows the vault " + app.vault.getName() + ", not the test vault " + ARGS.vault);
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const rowOf = (name) => [...(app.setting.containerEl?.querySelectorAll(".setting-item") ?? [])].find((row) => row.querySelector(".setting-item-name")?.textContent === name);
  const textOf = (name) => rowOf(name)?.querySelector(".setting-item-description")?.textContent?.trim() ?? null;
  const openPage = async (page) => {
    app.setting.open();
    app.setting.openTabById("zotlit");
    await sleep(300);
    app.setting.navigateToSearchResult({ tab: app.setting.activeTab, pagePath: [page] });
    await sleep(700);
  };
  const findRow = async (name) => {
    for (const page of ["settings_page_zotero", "settings_page_advanced"]) {
      await openPage(page);
      if (rowOf(name)) return page;
    }
    return null;
  };
  const hex = async (path) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", await a.readBinary(path)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const filesOf = async (folder) => (await a.exists(folder)) ? (await a.list(folder)).files : [];
  const hashes = async (folder) => Object.fromEntries(await Promise.all((await filesOf(folder)).map(async (file) => [file.slice(folder.length + 1), await hex(file)])));
  const pool = async () => {
    const walk = async (dir) => { const out = {}; for await (const [name, handle] of dir.entries()) out[name] = handle.kind === "directory" ? await walk(handle) : (await handle.getFile()).size; return out; };
    let root;
    try { root = await (await navigator.storage.getDirectory()).getDirectoryHandle("zotlit"); } catch (error) { if (error?.name === "NotFoundError") return null; throw error; }
    return await walk(root);
  };
  const records = () => Object.fromEntries(RECORDS.map((key) => [key, app.loadLocalStorage(key)]));
  const vaultPath = app.appId.split("/").filter(Boolean);
  const inPool = (tree) => { let node = tree; for (const part of vaultPath) node = node?.[part]; return node !== undefined; };
  const state = async () => ({
    searchIndex: rowOf(ARGS.names.searchIndex)?.querySelector('[role="status"]')?.textContent?.trim() ?? null,
    status: rowOf(ARGS.names.status)?.querySelector(".setting-item-description > span")?.textContent?.trim() ?? textOf(ARGS.names.status),
    pack: [...(app.setting.containerEl?.querySelectorAll(".setting-item") ?? [])].filter((row) => row.querySelector(".setting-item-name")?.textContent !== ARGS.names.searchIndex).map((row) => row.querySelector(".setting-item-description")?.textContent?.trim() ?? "").find((text) => text.includes(ARGS.names.pack)) ?? null,
    secretKept: app.secretStorage.getSecret(ARGS.secret) !== null,
    records: records(),
    pool: await pool(),
    vaultPool: inPool(await pool()),
    lookup: app.plugins.plugins.zotlit?.services?.itemLookup?.state() ?? null,
    version: app.plugins.manifests.zotlit?.version ?? null,
    resources: app.plugins.manifests["zotlit-resources"]?.version ?? null,
  });
`;

const BODIES: Record<PluginStep["step"], string> = {
  install: String.raw`
    if (await a.exists(backup)) throw new Error("A backup of an earlier pass is still in the vault: restore it first");
    const before = { records: records(), secrets: app.secretStorage.listSecrets(), pool: await pool(), hashes: {}, folders: [] };
    if (inPool(before.pool)) throw new Error("The test vault has online library data on this phone already: remove it before the pass");
    for (const plugin of PLUGINS) if (await a.exists(plugins + "/" + plugin)) before.folders.push(plugin);
    await a.mkdir(backup);
    for (const plugin of PLUGINS) {
      const from = plugins + "/" + plugin;
      before.hashes[plugin] = await hashes(from);
      await a.mkdir(backup + "/" + plugin);
      for (const file of await filesOf(from)) await a.writeBinary(backup + "/" + plugin + file.slice(from.length), await a.readBinary(file));
    }
    await a.write(backup + "/state.json", JSON.stringify(before));
    for (const [plugin, files] of Object.entries(SERVED)) {
      if (!(await a.exists(plugins + "/" + plugin))) await a.mkdir(plugins + "/" + plugin);
      for (const file of files) {
        const answer = await fetch(ARGS.base + "_/" + plugin + "/" + file);
        if (!answer.ok) throw new Error("The served file " + plugin + "/" + file + " answered " + answer.status);
        await a.writeBinary(plugins + "/" + plugin + "/" + file, await answer.arrayBuffer());
      }
    }
    app.secretStorage.setSecret(ARGS.secret, STEP.key);
    app.saveLocalStorage("zotlit-zotero-web-api-key-secret", ARGS.secret);
    app.saveLocalStorage("zotlit-zotero-web-api-url", ARGS.base.replace(/\/$/, ""));
    return { before, installed: { zotlit: await hashes(plugins + "/zotlit"), resources: await hashes(plugins + "/zotlit-resources") } };
  `,
  read: String.raw`
    await openPage("settings_page_zotero");
    return await state();
  `,
  search: String.raw`
    const lookup = app.plugins.plugins.zotlit?.services?.itemLookup;
    if (!lookup) throw new Error("ZotLit gives no item lookup");
    const answers = [];
    for (const q of STEP.queries) {
      const at = performance.now();
      try {
        const hits = await lookup.search(q, { limit: 20 });
        answers.push({ q, ms: Math.round(performance.now() - at), keys: hits.map((hit) => hit.item.key) });
      } catch (error) {
        answers.push({ q, ms: Math.round(performance.now() - at), error: String(error?.message ?? error) });
      }
    }
    return answers;
  `,
  remove: String.raw`
    const page = await findRow(ARGS.names.removeRow);
    if (!page) throw new Error("Missing: the row " + ARGS.names.removeRow);
    const row = rowOf(ARGS.names.removeRow);
    row.scrollIntoView({ block: "center" });
    (row.querySelector(".setting-item-control button") ?? row).click();
    let button = null;
    for (let i = 0; i < 100 && !button; i++) {
      await sleep(100);
      button = [...document.querySelectorAll(".modal-container .modal button")].find((el) => el.textContent === ARGS.names.removeAction);
    }
    if (!button) throw new Error("Missing: the button " + ARGS.names.removeAction + " of the confirm dialog");
    const logs = [];
    const { warn, error } = console;
    console.warn = (...parts) => { logs.push(parts.map(String).join(" ")); warn(...parts); };
    console.error = (...parts) => { logs.push(parts.map(String).join(" ")); error(...parts); };
    const at = performance.now();
    button.click();
    let after = null;
    let notices = [];
    try {
      for (let i = 0; i < 150; i++) {
        await sleep(200);
        notices = [...new Set([...notices, ...[...document.querySelectorAll(".notice")].map((el) => el.textContent)])];
        after = await state();
        if (!after.records["zotlit-zotero-web-api-key-secret"] && !after.vaultPool) break;
      }
    } finally {
      console.warn = warn;
      console.error = error;
    }
    return { page, ms: Math.round(performance.now() - at), after, notices, logs: logs.slice(0, 20) };
  `,
  link: String.raw`
    app.saveLocalStorage("zotlit-zotero-web-api-key-secret", ARGS.secret);
    return records();
  `,
  restore: String.raw`
    if (!(await a.exists(backup))) throw new Error("No backup of the pass is in the vault");
    const before = JSON.parse(await a.read(backup + "/state.json"));
    for (const plugin of PLUGINS) if (app.plugins.plugins[plugin]) await app.plugins.disablePlugin(plugin);
    for (const [key, value] of Object.entries(before.records)) app.saveLocalStorage(key, value);
    if (!before.secrets.includes(ARGS.secret)) app.secretStorage.deleteSecret(ARGS.secret);
    const root = await (await navigator.storage.getDirectory()).getDirectoryHandle("zotlit").catch(() => null);
    const removed = [];
    if (root) {
      let parent = root;
      for (const part of vaultPath.slice(0, -1)) parent = await parent.getDirectoryHandle(part).catch(() => null);
      const leaf = vaultPath.at(-1);
      const existed = inPool(before.pool);
      if (parent && !existed) await parent.removeEntry(leaf, { recursive: true }).then(() => removed.push("zotlit/" + app.appId), () => null);
    }
    for (const plugin of PLUGINS) {
      const to = plugins + "/" + plugin;
      const from = backup + "/" + plugin;
      if (!before.folders.includes(plugin)) {
        if (await a.exists(to)) await a.rmdir(to, true);
        continue;
      }
      for (const file of await filesOf(to)) if (!(file.slice(to.length + 1) in before.hashes[plugin])) await a.remove(file);
      for (const file of await filesOf(from)) await a.writeBinary(to + file.slice(from.length), await a.readBinary(file));
    }
    const now = { zotlit: await hashes(plugins + "/zotlit"), "zotlit-resources": await hashes(plugins + "/zotlit-resources") };
    const same = PLUGINS.every((plugin) => JSON.stringify(Object.entries(now[plugin]).sort()) === JSON.stringify(Object.entries(before.hashes[plugin]).sort()));
    if (!same) throw new Error("The restored plugin files differ from the backup; the backup stays in the vault");
    await a.rmdir(backup, true);
    return { same, removed, records: records(), secrets: app.secretStorage.listSecrets(), pool: await pool() };
  `,
};

export const POLL_EXPRESSION = `(() => {
  const job = globalThis.__zotlitPhonePass;
  return JSON.stringify(job ? { id: job.id, running: job.running, value: job.value, error: job.error, origin: performance.timeOrigin } : { missing: true, origin: performance.timeOrigin });
})()`;

function pluginBody(args: PluginStepArgs, step: PluginStep): string {
  return `(async () => {
  const ARGS = ${JSON.stringify(args)};
  const STEP = ${JSON.stringify(step)};
  const BACKUP = ${JSON.stringify(BACKUP)};
  const PLUGINS = ${JSON.stringify(PLUGINS)};
  const SERVED = ${JSON.stringify(SERVED)};
  const RECORDS = ${JSON.stringify(RECORDS)};
  ${PRELUDE}
  ${BODIES[step.step]}
})`;
}

export function pluginExpression(
  args: PluginStepArgs,
  step: PluginStep,
  id: string,
): string {
  return `(() => {
  if (globalThis.__zotlitPhonePass?.running) return "busy";
  const job = { id: ${JSON.stringify(id)}, running: true };
  globalThis.__zotlitPhonePass = job;
  (${pluginBody(args, step)})().then(
    (value) => { job.running = false; job.value = JSON.stringify(value); },
    (error) => { job.running = false; job.error = String(error?.message ?? error); },
  );
  return "started";
})()`;
}
