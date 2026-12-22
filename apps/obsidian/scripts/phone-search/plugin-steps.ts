export interface PluginStepNames {
  readonly searchIndex: string;
  readonly ready: string;
  readonly status: string;
  readonly removeRow: string;
  readonly removeAction: string;
  readonly pack: string;
  readonly citationInstruction: string;
  readonly refusals: readonly string[];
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
  | { readonly step: "restore" }
  | {
      readonly step: "stage";
      readonly files: Readonly<Record<string, string>>;
    }
  | { readonly step: "unstage"; readonly paths: readonly string[] }
  | {
      readonly step: "open";
      readonly path: string;
      readonly selector: string;
      readonly preview: boolean;
      readonly seconds: number;
      readonly settleMs: number;
    }
  | { readonly step: "libraryReset" }
  | {
      readonly step: "library";
      readonly keep: boolean;
      readonly seconds: number;
      readonly settleMs: number;
    }
  | {
      readonly step: "librarySearch";
      readonly queries: readonly string[];
      readonly seconds: number;
      readonly settleMs: number;
    }
  | {
      readonly step: "suggest";
      readonly path: string;
      readonly queries: readonly string[];
      readonly controlRows: number;
    }
  | {
      readonly step: "imeStart";
      readonly path: string;
      readonly opening: string;
      readonly query: string;
      readonly everyMs: number;
      readonly scripted: boolean;
    }
  | { readonly step: "imeStop" }
  | {
      readonly step: "scoped";
      readonly libraryID: number;
      readonly queries: readonly string[];
    };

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

export function blocksSince(
  gaps: readonly (readonly [startMs: number, gapMs: number])[],
  at: number,
): number[] {
  return gaps.filter(([start, gap]) => start + gap > at).map(([, gap]) => gap);
}

export function showsAnswer(
  visible: readonly string[],
  earlier: readonly string[],
): boolean {
  return visible.length > 0 && visible.every((key) => !earlier.includes(key));
}

export function searchWord(
  queries: readonly string[],
  texts: readonly string[],
  refused: boolean,
): string {
  if (texts.length === 0 && !refused)
    throw new Error(
      "Recent showed no rows and no refusal: check that the library synced on the phone before the search sample",
    );
  const query = queries.find((word) =>
    texts.every((text) => !text.toLowerCase().includes(word.toLowerCase())),
  );
  if (!query)
    throw new Error(
      "Every search word is in a row of Recent: add a search word that no Recent row holds to the picks of the pass",
    );
  return query;
}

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
  const leavesOf = (path) => app.workspace.getLeavesOfType("markdown").concat(app.workspace.getLeavesOfType("zotlit-query-file")).filter((leaf) => leaf.view.file?.path === path);
  const frameTasks = () => {
    const tasks = [];
    const attribution = (PerformanceObserver.supportedEntryTypes ?? []).includes("long-animation-frame");
    const observer = attribution
      ? new PerformanceObserver((list) => {
          for (const entry of list.getEntries())
            if (entry.duration > 50) tasks.push({ startMs: entry.startTime, durationMs: entry.duration, scripts: entry.scripts.map((script) => ({ source: script.sourceURL, name: script.sourceFunctionName, invoker: script.invoker, durationMs: script.duration })) });
        })
      : null;
    observer?.observe({ type: "long-animation-frame" });
    return {
      attribution,
      stop: (since) => {
        observer?.disconnect();
        return tasks.filter((task) => task.startMs + task.durationMs >= since).map((task) => ({
          startMs: Math.round(task.startMs - since),
          durationMs: Math.round(task.durationMs),
          longestScriptMs: Math.round(Math.max(0, ...task.scripts.map((script) => script.durationMs))),
          zotlit: task.scripts.some((script) => /zotlit/i.test([script.source, script.name, script.invoker].join(" "))),
          scripts: task.scripts.map((script) => script.invoker + " " + (script.name || "?") + " " + script.source + " " + Math.round(script.durationMs) + " ms"),
        }));
      },
    };
  };
  const heartbeat = () => {
    const beat = { last: performance.now(), gaps: [], on: true };
    const tick = () => {
      const now = performance.now();
      beat.gaps.push([beat.last, now - beat.last]);
      beat.last = now;
      if (beat.on) setTimeout(tick, 0);
    };
    setTimeout(tick, 0);
    return beat;
  };
  const timed = async ({ start, root, visible }) => {
    const beat = heartbeat();
    const frames = frameTasks();
    await sleep(300);
    const before = new Set(document.querySelectorAll(".notice"));
    const at = performance.now();
    await start();
    const refusedText = () => ARGS.names.refusals.filter((text) => root()?.textContent.includes(text) || [...document.querySelectorAll(".notice")].some((el) => !before.has(el) && el.textContent === text));
    let first = null;
    while (performance.now() < at + STEP.seconds * 1000) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      if (visible().length > 0) { first = performance.now() - at; break; }
      if (refusedText().length > 0) break;
    }
    await sleep(STEP.settleMs);
    beat.on = false;
    const end = performance.now();
    const gaps = blocksSince(beat.gaps, at);
    return {
      firstRowMs: first === null ? null : Math.round(first),
      rows: visible().length,
      longestBlockMs: Math.round(Math.max(0, ...gaps)),
      blocksOver50: gaps.filter((gap) => gap > 50).length,
      refused: refusedText(),
      attribution: frames.attribution,
      tasks: frames.stop(at),
      startedAt: Math.round(performance.timeOrigin + at),
      endedAt: Math.round(performance.timeOrigin + end),
    };
  };
  const libraryLeaf = () => app.workspace.getLeavesOfType("zotlit-library")[0];
  const paperRows = () => [...(libraryLeaf()?.view.containerEl.querySelectorAll("[data-query-papers-row]") ?? [])];
  const paperKey = (el) => el.getAttribute("data-query-papers-row");
  const visiblePapers = () => paperRows().filter((el) => { const box = el.getBoundingClientRect(); return box.width > 0 && box.height > 0 && box.bottom > 0 && box.top < innerHeight && el.textContent.trim() !== ""; });
  const libraryDocument = () => {
    const { settings, bridge } = app.plugins.plugins.zotlit.services;
    return bridge.runSync(settings.current)["library.document"] ?? null;
  };
`;

const BODIES: Record<PluginStep["step"], string> = {
  install: String.raw`
    if (await a.exists(backup)) throw new Error("A backup of an earlier pass is still in the vault: run the pass with PHONE_MODE=restore first");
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
  scoped: String.raw`
    const lookup = app.plugins.plugins.zotlit?.services?.itemLookup;
    if (!lookup) throw new Error("ZotLit gives no item lookup");
    const libraries = [{ libraryID: STEP.libraryID, name: null, selector: { type: "group" } }];
    const answers = [];
    for (const q of STEP.queries) {
      const at = performance.now();
      const hits = await lookup.search(q, { limit: 20, libraries });
      answers.push({ q, ms: Math.round(performance.now() - at), hits: hits.length });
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
      for (let attempt = 0; parent && !existed && removed.length === 0 && attempt < 20; attempt++) {
        if (attempt > 0) await sleep(500);
        await parent.removeEntry(leaf, { recursive: true }).then(() => removed.push("zotlit/" + app.appId), () => null);
      }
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
  stage: String.raw`
    for (const [path, text] of Object.entries(STEP.files)) {
      if (await a.exists(path)) throw new Error("The test file " + path + " exists in the vault already");
      const folder = path.split("/").slice(0, -1).join("/");
      if (folder && !(await a.exists(folder))) await a.mkdir(folder);
      await app.vault.create(path, text);
    }
    return Object.keys(STEP.files);
  `,
  unstage: String.raw`
    const removed = [];
    for (const path of STEP.paths) {
      for (const leaf of leavesOf(path)) leaf.detach();
      const file = app.vault.getFileByPath(path);
      if (file) {
        await app.vault.delete(file);
        removed.push(path);
      }
    }
    return removed;
  `,
  open: String.raw`
    app.setting.close();
    const file = app.vault.getFileByPath(STEP.path);
    if (!file) throw new Error("Missing: the test file " + STEP.path);
    for (const leaf of leavesOf(STEP.path)) leaf.detach();
    await sleep(500);
    let leaf = null;
    const result = await timed({
      start: async () => {
        leaf = app.workspace.getLeaf("tab");
        await leaf.openFile(file, STEP.preview ? { state: { mode: "preview" } } : undefined);
        app.workspace.setActiveLeaf(leaf, { focus: true });
      },
      root: () => leaf.view.containerEl,
      visible: () => [...leaf.view.containerEl.querySelectorAll(STEP.selector)].filter((el) => { const box = el.getBoundingClientRect(); return box.width > 0 && box.height > 0; }),
    });
    leaf.detach();
    return result;
  `,
  libraryReset: String.raw`
    for (const leaf of app.workspace.getLeavesOfType("zotlit-library")) leaf.detach();
    await sleep(1000);
    const { settings, bridge } = app.plugins.plugins.zotlit.services;
    bridge.runSync(settings.update({ "library.document": null }));
    await bridge.runPromise(settings.flush);
    await app.workspace.saveLayout();
    return { document: libraryDocument() };
  `,
  library: String.raw`
    app.setting.close();
    if (libraryLeaf()) throw new Error("The Library View was open before the sample: the libraryReset step did not close it. Close the Library View on the phone and run the pass again");
    if (libraryDocument() !== null) throw new Error("The Library View kept an earlier state: " + JSON.stringify(libraryDocument()) + ". The libraryReset step did not clear it. Close the Library View on the phone and run the pass again");
    await sleep(500);
    const result = await timed({
      start: () => { if (!app.commands.executeCommandById("zotlit:open-library-view")) throw new Error("Missing: the command that opens the Library View"); },
      root: () => libraryLeaf()?.view.containerEl,
      visible: visiblePapers,
    });
    const { view } = libraryLeaf();
    if (view.tree.state.node.kind !== "recent" || view.search.state.text !== "") throw new Error("The Library View did not open on Recent with an empty search: check that the plugin build on the phone opens the Library View on Recent when it has no earlier state");
    const matched = view.query.state.getState().results?.matched ?? null;
    if (STEP.keep) {
      await Promise.all([view.tree.settled, view.searched, view.query.settled]);
      return { settledMs: Math.round(performance.timeOrigin + performance.now() - result.startedAt) };
    }
    libraryLeaf().detach();
    return { ...result, matched };
  `,
  librarySearch: String.raw`
    const { view } = libraryLeaf();
    const { failure: refused } = view.query.state.getState();
    const earlier = paperRows().map(paperKey);
    const query = searchWord(STEP.queries, paperRows().map((el) => el.textContent), Boolean(refused));
    const input = view.containerEl.querySelector("[data-library-search] input");
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    let stopped = null;
    const result = await timed({
      start: () => {
        setValue.call(input, query);
        input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: query }));
      },
      root: () => view.query.state.getState().failure === refused ? null : view.containerEl,
      visible: () => {
        const rows = visiblePapers();
        if (!showsAnswer(rows.map(paperKey), earlier)) return [];
        stopped ??= rows.map(paperKey);
        return rows;
      },
    });
    const { results } = view.query.state.getState();
    const answer = new Set((results?.rows ?? []).map((row) => row.indexedKey));
    if (view.search.state.text !== query) throw new Error("The search box holds " + view.search.state.text + ", not " + query);
    if (stopped?.some((key) => !answer.has(key))) throw new Error("The clock stopped on a row that is not in the answer to " + query);
    if (earlier.some((key) => answer.has(key))) throw new Error("The answer to " + query + " holds a row that Recent showed");
    libraryLeaf().detach();
    return { ...result, query, matched: results?.matched ?? null };
  `,
  suggest: String.raw`
    app.setting.close();
    const file = app.vault.getFileByPath(STEP.path);
    if (!file) throw new Error("Missing: the test file " + STEP.path);
    const leaf = app.workspace.getLeaf("tab");
    await leaf.openFile(file, { state: { mode: "source", source: true } });
    app.workspace.setActiveLeaf(leaf, { focus: true });
    await sleep(800);
    const editor = leaf.view.editor;
    if (!editor) throw new Error("The test note opened with no editor");
    const type = (text) => editor.cm.dispatch({ ...editor.cm.state.replaceSelection(text), userEvent: "input.type" });
    const manager = app.workspace.editorSuggest;
    const suggest = manager.suggests.find((candidate) => candidate.instructionsEl?.textContent?.includes(ARGS.names.citationInstruction));
    if (!suggest) throw new Error("ZotLit registered no Citation Suggester");
    const EditorSuggest = Object.getPrototypeOf(Object.getPrototypeOf(suggest)).constructor;
    class Control extends EditorSuggest {
      onTrigger(cursor, edited) {
        const found = /\[=([^\]]*)$/.exec(edited.getLine(cursor.line).slice(0, cursor.ch));
        return found ? { start: { line: cursor.line, ch: found.index }, end: cursor, query: found[1] } : null;
      }
      getSuggestions(context) { return Array.from({ length: STEP.controlRows }, (_, index) => context.query + " " + index); }
      renderSuggestion(value, el) { el.setText(value); }
      selectSuggestion() {}
    }
    const beat = heartbeat();
    const at = performance.now();
    const typeInto = async (target, opening, pick) => {
      const own = Object.getPrototypeOf(target);
      let shown = null;
      let key = null;
      target.trigger = function (...parts) {
        if (key && key.triggerAt === null) key.triggerAt = performance.now();
        return own.trigger.apply(this, parts);
      };
      target.onTrigger = function (...parts) {
        const from = performance.now();
        const result = own.onTrigger.apply(this, parts);
        if (key) key.triggerMs = performance.now() - from;
        return result;
      };
      target.getSuggestions = function (...parts) {
        const pressed = key;
        if (pressed) pressed.called ??= performance.now();
        const result = own.getSuggestions.apply(this, parts);
        if (pressed) Promise.resolve(result).then(() => { pressed.resolved = performance.now(); }, () => undefined);
        return result;
      };
      target.showSuggestions = function (...parts) {
        const from = performance.now();
        const result = own.showSuggestions.apply(this, parts);
        const now = performance.now();
        if (key) { key.drawMs = now - from; key.shownAt = now; }
        shown?.(now);
        return result;
      };
      const answer = (wait) => new Promise((resolve) => {
        const from = performance.now();
        const timer = setTimeout(() => { shown = null; resolve({ ms: null }); }, wait);
        shown = (now) => { shown = null; clearTimeout(timer); resolve({ ms: now - from }); };
      });
      const round = (ms) => ms === null || ms === undefined ? null : Math.round(ms);
      const answers = [];
      try {
        for (const q of STEP.queries) {
          editor.setValue("");
          editor.setCursor({ line: 0, ch: 0 });
          editor.focus();
          await sleep(300);
          const opened = answer(5000);
          type(opening);
          const open = await opened;
          const keys = [];
          const splits = [];
          for (const letter of q) {
            await sleep(150);
            const pressed = { at: performance.now(), triggerAt: null, triggerMs: null, called: null, resolved: null, drawMs: null, shownAt: null };
            key = pressed;
            const next = answer(3000);
            type(letter);
            const reply = await next;
            key = null;
            keys.push(round(reply.ms));
            splits.push({
              waitMs: pressed.triggerAt === null ? null : Math.round(pressed.triggerAt - pressed.at),
              triggerMs: pressed.triggerMs === null ? null : Math.round(pressed.triggerMs * 10) / 10,
              callMs: pressed.called === null ? null : Math.round(pressed.called - pressed.at),
              answerMs: pressed.resolved === null || pressed.called === null ? null : Math.round(pressed.resolved - pressed.called),
              drawMs: round(pressed.drawMs),
              ownMs: pressed.shownAt === null || pressed.called === null ? null : Math.round(pressed.shownAt - pressed.called),
              shownMs: round(reply.ms),
            });
          }
          const rows = document.querySelectorAll(".suggestion-container .suggestion-item").length;
          let pickReadMs = null;
          const picked = pick ? target.suggestions?.values?.[0]?.item?.indexedKey : undefined;
          if (picked) {
            const from = performance.now();
            const item = await app.plugins.plugins.zotlit.services.itemLookup.item(picked);
            if (item) pickReadMs = Math.round(performance.now() - from);
          }
          answers.push({ q, openMs: round(open.ms), keys, splits, pickReadMs, rows });
          editor.setValue("");
          await sleep(300);
        }
      } finally {
        for (const name of ["trigger", "onTrigger", "getSuggestions", "showSuggestions"]) delete target[name];
      }
      return answers;
    };
    const control = new Control(app);
    let answers;
    let controlAnswers;
    try {
      answers = await typeInto(suggest, "[@", true);
      manager.addSuggest(control);
      controlAnswers = await typeInto(control, "[=", false);
    } finally {
      beat.on = false;
      manager.removeSuggest(control);
      editor.setValue("");
      leaf.detach();
    }
    const gaps = blocksSince(beat.gaps, at);
    return { answers, control: controlAnswers, longestBlockMs: Math.round(Math.max(0, ...gaps)), blocksOver50: gaps.filter((gap) => gap > 50).length };
  `,
  imeStart: String.raw`
    app.setting.close();
    const file = app.vault.getFileByPath(STEP.path);
    if (!file) throw new Error("Missing: the test file " + STEP.path);
    const text = await app.vault.read(file);
    const leaf = app.workspace.getLeaf("tab");
    await leaf.openFile(file, { state: { mode: "source", source: false } });
    app.workspace.setActiveLeaf(leaf, { focus: true });
    await sleep(1500);
    const editor = leaf.view.editor;
    if (!editor) throw new Error("The test note opened with no editor");
    editor.setCursor(editor.offsetToPos(editor.getValue().length));
    editor.replaceSelection("\n\n");
    editor.focus();
    await sleep(500);
    const probe = { file, text, leaf, keys: [], frames: [], longTasks: [], on: true, frameTasks: frameTasks(), startedAt: performance.now() };
    const onKey = () => {
      const now = performance.now();
      if (probe.keys.length === 0 || now - probe.keys.at(-1) > 30) probe.keys.push(now);
    };
    const content = editor.cm.contentDOM;
    if (!STEP.scripted) {
      content.addEventListener("compositionupdate", onKey, true);
      content.addEventListener("input", onKey, true);
      probe.off = () => {
        content.removeEventListener("compositionupdate", onKey, true);
        content.removeEventListener("input", onKey, true);
      };
    }
    const frame = () => {
      probe.frames.push(performance.now());
      if (probe.on) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
    probe.observers = [];
    if ((PerformanceObserver.supportedEntryTypes ?? []).includes("longtask")) {
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) probe.longTasks.push({ startMs: entry.startTime, durationMs: entry.duration });
      });
      observer.observe({ type: "longtask" });
      probe.observers.push(observer);
    }
    globalThis.__zotlitIme = probe;
    await new Promise((resolve) => requestAnimationFrame(resolve));
    if (STEP.scripted) {
      const type = (typed) => {
        probe.keys.push(performance.now());
        editor.cm.dispatch({ ...editor.cm.state.replaceSelection(typed), userEvent: "input.type" });
      };
      type(STEP.opening);
      for (const key of STEP.query) {
        await sleep(STEP.everyMs);
        type(key);
      }
    }
    return { attribution: probe.frameTasks.attribution };
  `,
  imeStop: String.raw`
    const probe = globalThis.__zotlitIme;
    if (!probe) throw new Error("No typing probe runs on the phone");
    await sleep(1500);
    probe.on = false;
    for (const observer of probe.observers) observer.disconnect();
    probe.off?.();
    const editor = probe.leaf.view.editor;
    const typed = editor.getLine(editor.lastLine());
    const rows = document.querySelectorAll(".suggestion-container .suggestion-item").length;
    const keyToFrameMs = probe.keys.map((at) => {
      const next = probe.frames.find((frame) => frame > at);
      return next === undefined ? null : Math.round(next - at);
    });
    const gaps = probe.frames.slice(1).map((frame, index) => frame - probe.frames[index]);
    const result = {
      attribution: probe.frameTasks.attribution,
      keyToFrameMs,
      longestFrameGapMs: Math.round(Math.max(0, ...gaps)),
      tasks: probe.frameTasks.stop(probe.startedAt),
      longTasksMs: probe.longTasks.filter((task) => task.startMs + task.durationMs >= probe.startedAt).map((task) => Math.round(task.durationMs)),
      rows,
      typed,
    };
    probe.leaf.detach();
    await app.vault.modify(probe.file, probe.text);
    delete globalThis.__zotlitIme;
    return result;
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
  const blocksSince = ${blocksSince.toString()};
  const showsAnswer = ${showsAnswer.toString()};
  const searchWord = ${searchWord.toString()};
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
