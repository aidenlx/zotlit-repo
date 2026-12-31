import type {
  HeadlessDocument,
  PdfEngine,
  PdfReader,
  RangedDocumentSource,
} from "#/core/index.ts";
import type { PdfReaderRegistration } from "#/obsidian/register.ts";
import type {
  App,
  ItemView,
  PluginManifest,
  View,
  WorkspaceLeaf,
} from "obsidian";
import { Component, TFile } from "obsidian";

import { keptValues } from "#/obsidian/kept.ts";
import { makeLayer } from "#/obsidian/layer.ts";
import { registerPdfReader } from "#/obsidian/register.ts";
import { fixturePdf } from "#test/fixtures.ts";
import { paddingBeforeContentPdf, pdfDataUrl } from "#test/pdf.ts";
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
  TRIAL_PLATFORM,
  TrialPlugin,
  trialApp,
  trialLeaf,
} from "#test/trial-host.ts";

const NAVIGATION = fixturePdf("pdf-reader/navigation.pdf");
const FAR_CONTENT = paddingBeforeContentPdf(3, 256 * 1024);
const UNREAD = paddingBeforeContentPdf(4, 256 * 1024);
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
  readonly sourceAtPage3: number;
  readonly threeInARow: {
    readonly hiddenReadsWhileFrontLoads: readonly number[];
    readonly hiddenWaiting: readonly number[];
  };
  readonly frontEnds: Readonly<Record<string, BehindFront>>;
  readonly frontTriesAgain: BehindFront & {
    readonly hiddenWaitingWhileFrontStalls: number;
  };
  readonly imagesHeldWhileHidden: number;
  readonly closedWhileHidden: {
    readonly asked: boolean;
    readonly allAborted: boolean;
  };
  readonly failedWhileHidden: {
    readonly status: string | null;
    readonly drawnAfterRetry: boolean;
  };
  readonly vaultReadsWhileHidden: {
    readonly view: number;
    readonly embed: number;
  };
}

interface BehindFront {
  readonly hiddenReadsWhileFrontLoads: number;
  readonly hiddenWaiting: number;
}

interface Trial {
  readonly app: App;
  readonly plugin: TrialPlugin;
  readonly registration: PdfReaderRegistration;
  readonly waited: (key: string) => Promise<number>;
  readonly documents: ReadonlyMap<string, HeadlessDocument>;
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
    "display: none; position: fixed; top: 0; left: 0; width: 1200px; height: 1600px;",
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
  readonly failWith: (reason: string | null) => void;
  readonly hold: () => () => void;
}

function counted(key: string, bytes = NAVIGATION): CountedSource {
  let reads = 0;
  let held: Promise<void> | null = null;
  let failure: string | null = null;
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
      await held;
      if (failure !== null)
        throw Object.assign(new Error(failure), { reason: failure });
      return bytes.slice(offset, offset + length);
    },
    reads: () => reads,
    aborted: () => aborted.filter(Boolean).length,
    failWith: (reason) => {
      failure = reason;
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

function keepingDocuments(
  engine: PdfEngine,
  documents: Map<string, HeadlessDocument>,
): PdfEngine {
  return Object.assign(Object.create(engine) as PdfEngine, {
    load: async (...[source, options]: Parameters<PdfEngine["load"]>) => {
      const document = await engine.load(source, options);
      documents.set(source.key, document);
      return document;
    },
  });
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

async function backgroundOpenIntoHiddenTab({
  app,
  plugin,
  registration,
  waited,
}: Trial): Promise<OpenTabReport["background"]> {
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
  await within("a background open to load while hidden", waited(source.key));
  const readWhileHidden = source.reads() > 0;
  restored.host.style.display = "";
  return { readWhileHidden, shownByOpen, outcome: await settle(reader) };
}

async function hiddenBeforeAnswer(
  { app, plugin, registration, waited }: Trial,
  { owner, subpath }: { readonly owner: string; readonly subpath?: string },
): Promise<HiddenOpen> {
  const tab = shownTab(app, plugin);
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

function shownTab(app: App, plugin: TrialPlugin): Tab {
  const tab = hiddenTab(app, plugin);
  addStyle(tab.host, "display: block;");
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
  options: { readonly subpath?: string } = {},
): Promise<Tab> {
  const tab = hiddenTab(app, plugin);
  Object.assign(app.workspace, { getLeaf: () => tab.leaf });
  await registration.openSource(source, { ...options, active: false });
  return tab;
}

async function threeInARow(
  trial: Trial,
): Promise<OpenTabReport["threeInARow"]> {
  const front = await openFront(trial, "cloud/front.pdf", UNREAD);
  const reader = trial.registration.readerOf(front.tab.leaf.view);
  if (!reader) throw new Error("The front tab shows no reader");
  const hidden = ["cloud/first.pdf", "cloud/second.pdf"].map((key) =>
    counted(key, UNREAD),
  );
  for (const source of hidden) await openHidden(trial, source);
  await observeFor(
    HIDDEN_MS,
    "hidden PDFs read nothing while the front one loads",
  );
  const hiddenReadsWhileFrontLoads = hidden.map((source) => source.reads());
  const drawn = nextEvent(reader, "page-rendered");
  front.release();
  await within("a page of the front PDF", drawn);
  return {
    hiddenReadsWhileFrontLoads,
    hiddenWaiting: await within(
      "both hidden PDFs to hold their first pages after the front one drew",
      Promise.all(hidden.map((source) => trial.waited(source.key))),
    ),
  };
}

interface Front {
  readonly tab: Tab;
  readonly source: CountedSource;
  readonly release: () => void;
}

async function openFront(
  { app, plugin, registration }: Trial,
  key: string,
  bytes = FAR_CONTENT,
): Promise<Front> {
  const tab = shownTab(app, plugin);
  const source = counted(key, bytes);
  const release = source.hold();
  Object.assign(app.workspace, {
    getLeaf: () => tab.leaf,
    revealLeaf: async () => {},
  });
  await registration.openSource(source, { active: true });
  await readerIn(registration, tab.leaf);
  return { tab, source, release };
}

async function readsBehindFront(trial: Trial, key: string): Promise<number> {
  const hidden = counted(key, UNREAD);
  await openHidden(trial, hidden);
  await observeFor(HIDDEN_MS, "a hidden PDF reads or waits for its turn");
  return hidden.reads();
}

async function behindFront(
  trial: Trial,
  { name, bytes }: { readonly name: string; readonly bytes?: Uint8Array },
  end: (front: Front) => void | Promise<void>,
): Promise<BehindFront> {
  const front = await openFront(trial, `cloud/front-${name}.pdf`, bytes);
  const key = `cloud/behind-${name}.pdf`;
  const hiddenReadsWhileFrontLoads = await readsBehindFront(trial, key);
  await end(front);
  const hiddenWaiting = await within(
    `the hidden PDF to load once the front one ended: ${name}`,
    trial.waited(key),
  );
  front.tab.host.remove();
  return { hiddenReadsWhileFrontLoads, hiddenWaiting };
}

async function frontEnds(trial: Trial): Promise<OpenTabReport["frontEnds"]> {
  const failing =
    (reason: string) =>
    ({ source, release }: Front) => {
      source.failWith(reason);
      release();
    };
  const canvas = HTMLCanvasElement.prototype;
  const getContext: unknown = Reflect.get(canvas, "getContext");
  using stack = new DisposableStack();
  stack.defer(() => {
    Reflect.set(canvas, "getContext", getContext);
  });
  return {
    left: await behindFront(trial, { name: "left" }, ({ tab }) => {
      tab.host.style.display = "none";
    }),
    closed: await behindFront(trial, { name: "closed" }, ({ tab }) =>
      runOnClose(tab.leaf.view),
    ),
    failed: await behindFront(trial, { name: "failed" }, failing("failed")),
    gone: await behindFront(trial, { name: "gone" }, failing("gone")),
    password: await behindFront(
      trial,
      { name: "password", bytes: fixturePdf("pdf-reader/password.pdf") },
      ({ release }) => release(),
    ),
    canvas: await behindFront(trial, { name: "canvas" }, ({ release }) => {
      canvas.getContext = () => {
        throw new Error("no canvas");
      };
      release();
    }),
  };
}

async function frontTriesAgain(
  trial: Trial,
): Promise<OpenTabReport["frontTriesAgain"]> {
  const { tab, source, release } = await openFront(
    trial,
    "cloud/front-again.pdf",
  );
  source.failWith("failed");
  release();
  const behindStall = counted("cloud/behind-stall.pdf", UNREAD);
  await openHidden(trial, behindStall);
  const hiddenWaitingWhileFrontStalls = await within(
    "the hidden PDF to load while the front one offers Try again",
    trial.waited(behindStall.key),
  );
  source.failWith(null);
  const releaseAgain = source.hold();
  statusOf(tab)?.querySelector("button")?.click();
  const key = "cloud/behind-again.pdf";
  const hiddenReadsWhileFrontLoads = await readsBehindFront(trial, key);
  releaseAgain();
  return {
    hiddenWaitingWhileFrontStalls,
    hiddenReadsWhileFrontLoads,
    hiddenWaiting: await within(
      "the hidden PDF to load once the front one drew",
      trial.waited(key),
    ),
  };
}

async function sourceAtPage3(trial: Trial): Promise<number> {
  const source = counted("cloud/source-at-3.pdf", UNREAD);
  await openHidden(trial, source, { subpath: "#page=3" });
  return within("the hidden source to load its page", trial.waited(source.key));
}

async function imagesHeldWhileHidden(trial: Trial): Promise<number> {
  const source = counted("cloud/image.pdf", fixturePdf("pdf-reader/theme.pdf"));
  await openHidden(trial, source);
  const pageIndex = await within(
    "the hidden PDF with an image to load",
    trial.waited(source.key),
  );
  const page = await trial.documents.get(source.key)?.page(pageIndex);
  if (!page) throw new Error("The engine loaded no page with an image");
  return [...(page.objs as Iterable<unknown>)].length;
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
  source.failWith("failed");
  const tab = await openHidden(trial, source);
  const reader = await readerIn(trial.registration, tab.leaf);
  if (!reader) throw new Error("The hidden tab shows no reader");
  await observeFor(HIDDEN_MS, "a hidden PDF fails its read and waits");
  const status = statusOf(tab)?.querySelector("p")?.textContent ?? null;
  source.failWith(null);
  addStyle(tab.host, "display: block;");
  const drawn = nextEvent(reader, "page-rendered");
  statusOf(tab)?.querySelector("button")?.click();
  await within("the failed PDF to draw after Try again", drawn);
  return { status, drawnAfterRetry: true };
}

const PROBE = "plugins/reader/main.js";

async function vaultReadsWhileHidden(
  app: App,
): Promise<OpenTabReport["vaultReadsWhileHidden"]> {
  const reads = async (kind: "view" | "embed") => {
    let count = 0;
    using engine = testEngine();
    using layer = makeLayer({
      app: Object.assign({} satisfies Partial<App> as App, app, {
        vault: Object.assign({}, app.vault, {
          adapter: Object.assign({}, app.vault.adapter, {
            getResourcePath: (path: string) => {
              if (path !== PROBE) count++;
              return pdfDataUrl(NAVIGATION);
            },
          }),
        }),
      }),
      viewType: "trial-vault",
      displayName: "PDF",
      icon: "lucide-file-text",
      engine,
      extensions: [],
      t: (key) => key,
      platform: TRIAL_PLATFORM,
      dateTime: (iso) => iso,
      report: () => {},
      log: () => {},
      foundOpen: new Set(),
      rangeProbe: PROBE,
    });
    const host = document.createElement("div");
    addStyle(host, "display: none;");
    document.body.append(host);
    const { mount } = await layer.mounts();
    using mounted = mount({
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
      restored: false,
      kind,
    });
    if (!mounted) throw new Error("The layer mounted no reader");
    if (kind === "view")
      await within(
        "a hidden vault PDF to load",
        nextEvent(mounted.reader, "waiting"),
      );
    else await observeFor(HIDDEN_MS, "a hidden embed reads nothing");
    host.remove();
    return count;
  };
  return { view: await reads("view"), embed: await reads("embed") };
}

export async function run(): Promise<OpenTabReport> {
  installStyles();
  const app = trialApp();
  const manifest = { id: "trial", version: "9.9.9-trial" } as PluginManifest;
  const plugin = new TrialPlugin(app, manifest);
  plugin.load();
  const documents = new Map<string, HeadlessDocument>();
  const registration = registerPdfReader(plugin, {
    viewType: "trial-pdf",
    engine: keepingDocuments(testEngine(), documents),
    platform: TRIAL_PLATFORM,
    dateTime: (iso) => iso,
  });
  const trial = {
    app,
    plugin,
    registration,
    waited: waitingPages(registration),
    documents,
  };
  return {
    activeHidden: await activeLeafBehindShownTab(app, plugin, registration),
    background: await backgroundOpenIntoHiddenTab(trial),
    hiddenBeforeAnswer: await hiddenBeforeAnswer(trial, { owner: "asked" }),
    hiddenAtPage3: await hiddenBeforeAnswer(trial, {
      owner: "annotation",
      subpath: "#page=3",
    }),
    sourceAtPage3: await sourceAtPage3(trial),
    threeInARow: await threeInARow(trial),
    frontEnds: await frontEnds(trial),
    frontTriesAgain: await frontTriesAgain(trial),
    imagesHeldWhileHidden: await imagesHeldWhileHidden(trial),
    closedWhileHidden: await closedWhileHidden(trial),
    failedWhileHidden: await failedWhileHidden(trial),
    vaultReadsWhileHidden: await vaultReadsWhileHidden(app),
  };
}
