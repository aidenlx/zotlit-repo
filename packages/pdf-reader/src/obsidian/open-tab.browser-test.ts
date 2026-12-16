import type { PdfReader, RangedDocumentSource } from "#/core/index.ts";
import type { PdfReaderRegistration } from "#/obsidian/register.ts";
import type {
  App,
  ItemView,
  PluginManifest,
  View,
  WorkspaceLeaf,
} from "obsidian";
import { Component, TFile } from "obsidian";

import { setMockPlatform } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";

import { keptValues } from "#/obsidian/kept.ts";
import { makeLayer } from "#/obsidian/layer.ts";
import { registerPdfReader } from "#/obsidian/register.ts";
import { fixturePdf } from "#test/fixtures.ts";
import { paddingBeforeContentPdf } from "#test/pdf.ts";
import {
  addStyle,
  installStyles,
  nextEvent,
  observeFor,
  testEngine,
  within,
} from "#test/reader.ts";
import {
  runOnClose,
  TrialPlugin,
  trialApp,
  trialLeaf,
} from "#test/trial-host.ts";

const NAVIGATION = fixturePdf("pdf-reader/navigation.pdf");
const FAR_CONTENT = paddingBeforeContentPdf(3, 256 * 1024);
const SETTLE_MS = 3000;
const HIDDEN_MS = 1000;

type Outcome = "ready" | "waiting";

export interface OpenTabReport {
  readonly activeHidden: {
    readonly outcome: Outcome;
    readonly shown: boolean;
    readonly read: boolean;
  };
  readonly background: {
    readonly readWhileHidden: boolean;
    readonly shownByOpen: boolean;
    readonly outcome: Outcome;
  };
  readonly hiddenBeforeAnswer: HiddenOpen;
  readonly hiddenAtPage3: HiddenOpen;
  readonly restoredHidden: {
    readonly readWhileHidden: boolean;
    readonly outcome: Outcome;
  };
  readonly threeInARow: {
    readonly hiddenReadsWhileFrontLoads: readonly number[];
    readonly hiddenWaiting: readonly number[];
  };
  readonly frontLeft: {
    readonly hiddenReadsWhileFrontLoads: number;
    readonly hiddenWaiting: number;
  };
  readonly closedWhileHidden: {
    readonly asked: boolean;
    readonly allAborted: boolean;
  };
  readonly failedWhileHidden: {
    readonly status: string | null;
    readonly drawnAfterRetry: boolean;
  };
  readonly vaultReadsWhileHidden: {
    readonly asked: number;
    readonly restored: number;
    readonly embed: number;
  };
}

interface Trial {
  readonly app: App;
  readonly plugin: TrialPlugin;
  readonly registration: PdfReaderRegistration;
  readonly waited: (key: string) => Promise<number>;
}

interface HiddenOpen {
  readonly waiting: number;
  readonly readWhileHidden: boolean;
  readonly drawnWithNoNetwork: boolean;
}

interface Tab {
  readonly host: HTMLElement;
  readonly leaf: WorkspaceLeaf;
  readonly shown: () => boolean;
}

function waitingPages(
  registration: PdfReaderRegistration,
): (key: string) => Promise<number> {
  const pages = new Map<string, PromiseWithResolvers<number>>();
  const of = (key: string) => {
    const page = pages.get(key) ?? Promise.withResolvers<number>();
    pages.set(key, page);
    return page;
  };
  registration.addExtension({
    id: "trial-waiting",
    attach: () => {},
    attachSource: ({ reader, host }) => {
      const stop = reader.on("waiting", ({ pageIndex }) =>
        of(host.source.key).resolve(pageIndex),
      );
      return { [Symbol.dispose]: stop };
    },
  });
  return (key) => of(key).promise;
}

function hiddenTab(app: App, plugin: TrialPlugin): Tab {
  const host = document.createElement("div");
  addStyle(
    host,
    "display: none; position: fixed; top: 0; left: 0; width: 600px; height: 400px;",
  );
  document.body.append(host);
  return {
    host,
    leaf: trialLeaf(app, plugin, host),
    shown: () => host.style.display !== "none",
  };
}

interface CountedSource extends RangedDocumentSource {
  readonly reads: () => number;
  readonly aborted: () => number;
  readonly setOffline: (offline: boolean) => void;
  readonly hold: () => () => void;
}

function counted(key: string, bytes = NAVIGATION): CountedSource {
  let reads = 0;
  let held: Promise<void> | null = null;
  let offline = false;
  const aborted: boolean[] = [];
  return {
    kind: "ranged",
    key,
    name: "navigation.pdf",
    size: bytes.length,
    read: async (offset, length, signal) => {
      const index = reads++;
      aborted[index] = false;
      signal.addEventListener("abort", () => (aborted[index] = true), {
        once: true,
      });
      if (offline) throw new Error("offline");
      await held;
      return bytes.slice(offset, offset + length);
    },
    reads: () => reads,
    aborted: () => aborted.filter(Boolean).length,
    setOffline: (value) => {
      offline = value;
    },
    hold: () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      held = promise;
      return () => {
        held = null;
        resolve();
      };
    },
  };
}

async function readerIn(
  registration: PdfReaderRegistration,
  leaf: WorkspaceLeaf,
): Promise<PdfReader | null> {
  for (let tries = 0; tries < 100; tries++) {
    const reader = registration.readerOf(leaf.view);
    if (reader) return reader;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return null;
}

async function settle(reader: PdfReader | null): Promise<Outcome> {
  if (!reader) return "waiting";
  return Promise.race([
    reader.whenReady().then((document) => (document ? "ready" : "waiting")),
    new Promise<Outcome>((resolve) =>
      setTimeout(() => resolve("waiting"), SETTLE_MS),
    ),
  ]);
}

async function activeLeafBehindShownTab(
  app: App,
  plugin: TrialPlugin,
  registration: PdfReaderRegistration,
): Promise<OpenTabReport["activeHidden"]> {
  const behind = hiddenTab(app, plugin);
  const pending = counted("cloud/behind.pdf");
  const activeView = { leaf: behind.leaf } satisfies Partial<View> as View;
  Object.assign(app.workspace, {
    getLeaf: () => behind.leaf,
    getActiveViewOfType: () => activeView,
    revealLeaf: async (leaf: WorkspaceLeaf) => {
      if (leaf === behind.leaf) behind.host.style.display = "";
    },
  });
  registration.api.addSourceResolver({
    owner: "cloud",
    resolve: async () => pending,
  });
  await registration.api.openPending({
    key: pending.key,
    name: pending.name,
    owner: "cloud",
  });
  return {
    outcome: await settle(await readerIn(registration, behind.leaf)),
    shown: behind.shown(),
    read: pending.reads() > 0,
  };
}

async function backgroundOpenIntoHiddenTab(
  app: App,
  plugin: TrialPlugin,
  registration: PdfReaderRegistration,
): Promise<OpenTabReport["background"]> {
  const restored = hiddenTab(app, plugin);
  const source = counted("shelf.pdf");
  let shownByOpen = false;
  Object.assign(app.workspace, {
    getLeaf: () => restored.leaf,
    getActiveViewOfType: () => null,
    revealLeaf: async () => {
      shownByOpen = true;
    },
  });
  await registration.openSource(source, { active: false });
  const reader = await readerIn(registration, restored.leaf);
  await observeFor(HIDDEN_MS, "a background open reads nothing while hidden");
  const readWhileHidden = source.reads() > 0;
  restored.host.style.display = "";
  return { readWhileHidden, shownByOpen, outcome: await settle(reader) };
}

async function hiddenBeforeAnswer(
  { app, plugin, registration, waited }: Trial,
  { owner, subpath }: { readonly owner: string; readonly subpath?: string },
): Promise<HiddenOpen> {
  const tab = hiddenTab(app, plugin);
  addStyle(tab.host, "display: block; width: 1200px; height: 1600px;");
  const source = counted(`cloud/${owner}.pdf`, FAR_CONTENT);
  const answer = Promise.withResolvers<void>();
  const activeView = { leaf: tab.leaf } satisfies Partial<View> as View;
  Object.assign(app.workspace, {
    getLeaf: () => tab.leaf,
    getActiveViewOfType: () => activeView,
    revealLeaf: async () => {},
  });
  registration.api.addSourceResolver({
    owner,
    resolve: async () => {
      await answer.promise;
      return source;
    },
  });
  await registration.api.openPending(
    { key: source.key, name: source.name, owner },
    subpath === undefined ? {} : { subpath },
  );
  tab.host.style.display = "none";
  answer.resolve();
  const reader = await readerIn(registration, tab.leaf);
  if (!reader) throw new Error("The answered tab shows no reader");
  const waiting = await within(
    "the hidden reader to hold its first page",
    waited(source.key),
  );
  const readWhileHidden = source.reads() > 0;
  source.hold();
  const drawn = nextEvent(
    reader,
    "page-rendered",
    ({ page }) => page.pageIndex === waiting,
  );
  tab.host.style.display = "";
  await within("its first page once shown, with no answer to a read", drawn);
  return {
    waiting,
    readWhileHidden,
    drawnWithNoNetwork: reader.pageAt(waiting)?.rendered ?? false,
  };
}

async function restoredHidden(
  app: App,
  plugin: TrialPlugin,
  registration: PdfReaderRegistration,
): Promise<OpenTabReport["restoredHidden"]> {
  const tab = hiddenTab(app, plugin);
  const source = counted("cloud/restored.pdf", FAR_CONTENT);
  registration.api.addSourceResolver({
    owner: "restored",
    resolve: async () => source,
  });
  await tab.leaf.setViewState({
    type: `${registration.viewType}-source`,
    state: {
      source: { owner: "restored", key: source.key, name: source.name },
    },
  });
  const reader = await readerIn(registration, tab.leaf);
  await observeFor(HIDDEN_MS, "a restored PDF reads nothing while hidden");
  const readWhileHidden = source.reads() > 0;
  tab.host.style.display = "";
  return { readWhileHidden, outcome: await settle(reader) };
}

function shownTab(app: App, plugin: TrialPlugin): Tab {
  const tab = hiddenTab(app, plugin);
  addStyle(tab.host, "display: block; width: 1200px; height: 1600px;");
  return tab;
}

function statusOf({ leaf }: Tab): HTMLElement | null {
  return (leaf.view as ItemView).contentEl.querySelector<HTMLElement>(
    '[data-zpr-part="source-status"]',
  );
}

async function openHidden(
  { app, plugin, registration }: Trial,
  source: RangedDocumentSource,
): Promise<Tab> {
  const tab = hiddenTab(app, plugin);
  Object.assign(app.workspace, { getLeaf: () => tab.leaf });
  await registration.openSource(source, { active: false });
  return tab;
}

async function threeInARow(
  trial: Trial,
): Promise<OpenTabReport["threeInARow"]> {
  const { app, plugin, registration, waited } = trial;
  const unread = paddingBeforeContentPdf(4, 256 * 1024);
  const front = shownTab(app, plugin);
  const frontSource = counted("cloud/front.pdf", unread);
  const hidden = ["cloud/first.pdf", "cloud/second.pdf"].map((key) =>
    counted(key, unread),
  );
  const release = frontSource.hold();
  Object.assign(app.workspace, {
    getLeaf: () => front.leaf,
    revealLeaf: async () => {},
  });
  await registration.openSource(frontSource, { active: true });
  const reader = await readerIn(registration, front.leaf);
  if (!reader) throw new Error("The front tab shows no reader");
  for (const source of hidden) await openHidden(trial, source);
  await observeFor(
    HIDDEN_MS,
    "hidden PDFs read nothing while the front one loads",
  );
  const hiddenReadsWhileFrontLoads = hidden.map((source) => source.reads());
  const drawn = nextEvent(reader, "page-rendered");
  release();
  await within("a page of the front PDF", drawn);
  return {
    hiddenReadsWhileFrontLoads,
    hiddenWaiting: await within(
      "both hidden PDFs to hold their first pages after the front one drew",
      Promise.all(hidden.map((source) => waited(source.key))),
    ),
  };
}

async function frontLeft(trial: Trial): Promise<OpenTabReport["frontLeft"]> {
  const { app, plugin, registration, waited } = trial;
  const unread = paddingBeforeContentPdf(5, 256 * 1024);
  const front = shownTab(app, plugin);
  const frontSource = counted("cloud/left.pdf", unread);
  frontSource.hold();
  Object.assign(app.workspace, {
    getLeaf: () => front.leaf,
    revealLeaf: async () => {},
  });
  await registration.openSource(frontSource, { active: true });
  await readerIn(registration, front.leaf);
  const hidden = counted("cloud/behind-left.pdf", unread);
  await openHidden(trial, hidden);
  await observeFor(
    HIDDEN_MS,
    "a hidden PDF reads nothing behind the front one",
  );
  const hiddenReadsWhileFrontLoads = hidden.reads();
  front.host.style.display = "none";
  return {
    hiddenReadsWhileFrontLoads,
    hiddenWaiting: await within(
      "the hidden PDF to load once the front tab is left",
      waited(hidden.key),
    ),
  };
}

async function closedWhileHidden(
  trial: Trial,
): Promise<OpenTabReport["closedWhileHidden"]> {
  const source = counted("cloud/closed.pdf", FAR_CONTENT);
  source.hold();
  const tab = await openHidden(trial, source);
  await readerIn(trial.registration, tab.leaf);
  await observeFor(HIDDEN_MS, "a hidden PDF asks for its first bytes");
  const reads = source.reads();
  await runOnClose(tab.leaf.view);
  return { asked: reads > 0, allAborted: source.aborted() === reads };
}

async function failedWhileHidden(
  trial: Trial,
): Promise<OpenTabReport["failedWhileHidden"]> {
  const source = counted("cloud/failed.pdf", FAR_CONTENT);
  source.setOffline(true);
  const tab = await openHidden(trial, source);
  const reader = await readerIn(trial.registration, tab.leaf);
  if (!reader) throw new Error("The hidden tab shows no reader");
  await observeFor(HIDDEN_MS, "a hidden PDF fails its read and waits");
  const status = statusOf(tab)?.querySelector("p")?.textContent ?? null;
  source.setOffline(false);
  addStyle(tab.host, "display: block; width: 1200px; height: 1600px;");
  const drawn = nextEvent(reader, "page-rendered");
  statusOf(tab)?.querySelector("button")?.click();
  await within("the failed PDF to draw after Try again", drawn);
  return { status, drawnAfterRetry: true };
}

async function vaultReadsWhileHidden(
  app: App,
): Promise<OpenTabReport["vaultReadsWhileHidden"]> {
  const reads = async (request: {
    readonly kind: "view" | "embed";
    readonly restored: boolean;
  }) => {
    let count = 0;
    using engine = testEngine();
    using layer = makeLayer({
      app: Object.assign({} satisfies Partial<App> as App, app, {
        vault: Object.assign({}, app.vault, {
          readBinary: async () => {
            count++;
            return NAVIGATION.slice().buffer;
          },
        }),
      }),
      viewType: "trial-vault",
      displayName: "PDF",
      icon: "lucide-file-text",
      engine,
      extensions: [],
      t: (key) => key,
      report: () => {},
      log: () => {},
      foundOpen: new Set(),
    });
    const host = document.createElement("div");
    addStyle(host, "display: none;");
    document.body.append(host);
    using mounted = layer.mount({
      element: host,
      file: Object.assign(new TFile(), {
        path: "papers/navigation.pdf",
        name: "navigation.pdf",
        basename: "navigation",
        extension: "pdf",
      }),
      view: null,
      component: new Component(),
      sourcePath: null,
      kept: keptValues(new Map(), () => {}),
      subpath: null,
      ...request,
    });
    if (!mounted) throw new Error("The layer mounted no reader");
    await observeFor(HIDDEN_MS, "a hidden vault PDF reads or waits");
    host.remove();
    return count;
  };
  return {
    asked: await reads({ kind: "view", restored: false }),
    restored: await reads({ kind: "view", restored: true }),
    embed: await reads({ kind: "embed", restored: false }),
  };
}

export async function run(): Promise<OpenTabReport> {
  setMockPlatform({ isMacOS: false, isDesktopApp: true });
  installStyles();
  const app = trialApp();
  const manifest = { id: "trial", version: "9.9.9-trial" } as PluginManifest;
  const plugin = new TrialPlugin(app, manifest);
  plugin.load();
  const registration = registerPdfReader(plugin, {
    viewType: "trial-pdf",
    engine: testEngine(),
  });
  const trial = {
    app,
    plugin,
    registration,
    waited: waitingPages(registration),
  };
  return {
    activeHidden: await activeLeafBehindShownTab(app, plugin, registration),
    background: await backgroundOpenIntoHiddenTab(app, plugin, registration),
    hiddenBeforeAnswer: await hiddenBeforeAnswer(trial, { owner: "asked" }),
    hiddenAtPage3: await hiddenBeforeAnswer(trial, {
      owner: "annotation",
      subpath: "#page=3",
    }),
    restoredHidden: await restoredHidden(app, plugin, registration),
    threeInARow: await threeInARow(trial),
    frontLeft: await frontLeft(trial),
    closedWhileHidden: await closedWhileHidden(trial),
    failedWhileHidden: await failedWhileHidden(trial),
    vaultReadsWhileHidden: await vaultReadsWhileHidden(app),
  };
}
