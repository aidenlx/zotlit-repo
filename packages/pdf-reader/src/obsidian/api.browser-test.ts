import type { PdfReader } from "#/core/index.ts";
import type { EmbedComponent, EmbedCreator } from "#/obsidian/private.ts";
import type { PdfReaderRegistration } from "#/obsidian/register.ts";
import type { App, ItemView, PluginManifest, TFile } from "obsidian";
import { TFile as StandInFile } from "obsidian";

import type {
  ReaderExtension,
  ReaderHostContext,
  SourceProgress,
} from "@zotlit/reader-api";

import { registerPdfReader } from "#/obsidian/register.ts";
import { fixturePdf } from "#test/fixtures.ts";
import { bytesSource } from "#test/pdf.ts";
import { addStyle, installStyles, testEngine, within } from "#test/reader.ts";
import {
  TRIAL_PLATFORM,
  TrialPlugin,
  trialApp,
  trialLeaf,
} from "#test/trial-host.ts";

const NAVIGATION = fixturePdf("pdf-reader/navigation.pdf");
const LOCKED = fixturePdf("pdf-reader/password.pdf");

interface SourceStatusShot {
  readonly phase: string | null;
  readonly lines: readonly string[];
  readonly buttons: readonly string[];
}

function sourceStatusOf(host: HTMLElement): SourceStatusShot | null {
  const status = host.querySelector<HTMLElement>(
    '[data-zpr-part="source-status"]',
  );
  return (
    status && {
      phase: status.dataset.phase ?? null,
      lines: Array.from(status.querySelectorAll("p"), (p) => p.textContent),
      buttons: Array.from(
        status.querySelectorAll("button"),
        (button) => button.textContent,
      ),
    }
  );
}

interface Attached {
  readonly id: string;
  readonly subpath: string | null;
  readonly restored: boolean;
  readonly kind: string;
}

export interface ApiReport {
  readonly identity: {
    readonly pdfjsBuild: string;
    readonly viewType: string;
    readonly readerOfNull: boolean;
  };
  readonly attached: readonly Attached[];
  readonly lateNodes: { readonly before: number; readonly after: number };
  readonly lateDisposed: number;
  readonly twinNodes: {
    readonly before: number;
    readonly afterFirst: number;
    readonly afterBoth: number;
  };
  readonly loaded: { readonly pages: number };
  readonly unlocked: { readonly pages: number };
  readonly rejected: { readonly reason: unknown };
  /** The calls of the `md5` that `open` gave, in a reader that was open before. */
  readonly md5Reads: {
    readonly noMd5InLink: number;
    readonly md5InLink: number;
  };
  readonly pending: {
    readonly opened: boolean;
    readonly waiting: SourceStatusShot | null;
    readonly reported: SourceStatusShot | null;
    readonly ready: SourceStatusShot | null;
    readonly title: string | null;
    readonly pages: number | null;
  };
  readonly openedSource: {
    readonly status: string;
    readonly pages: number | null;
    readonly title: string | null;
    readonly returned: boolean;
    readonly reads: number;
  };
  readonly sourceExtensions: {
    readonly events: readonly string[];
    readonly marks: {
      readonly open: number;
      readonly afterClose: number;
      readonly afterUnload: number;
    };
  };
  readonly sourceAfterUnload: { readonly connected: boolean };
  readonly unload: readonly string[];
  readonly reports: readonly string[];
}

function trialFile(): TFile {
  const file = new StandInFile();
  file.path = "papers/navigation.pdf";
  file.name = "navigation.pdf";
  file.basename = "navigation";
  file.extension = "pdf";
  return file;
}

async function embed(
  app: App,
  file: TFile,
  subpath: string,
): Promise<{ readonly reader: PdfReader; readonly containerEl: HTMLElement }> {
  const containerEl = document.createElement("div");
  addStyle(containerEl, "position: relative; width: 600px; height: 400px;");
  document.body.append(containerEl);
  const creator = (
    app as App & {
      embedRegistry: { embedByExtension: Record<string, EmbedCreator> };
    }
  ).embedRegistry.embedByExtension.pdf!;
  const component = creator(
    { app, containerEl, linktext: file.path, sourcePath: "", depth: 0 },
    file,
    subpath,
  )!;
  component.load();
  await component.loadFile();
  const { reader } = component as EmbedComponent & {
    readonly reader: PdfReader | null;
  };
  if (!reader) throw new Error("The embed mounted no reader");
  return { reader, containerEl };
}

function sourceRecorder(
  id: string,
  events: string[],
  options: { readonly slot?: boolean } = {},
): ReaderExtension {
  return {
    id,
    attach: () => {
      events.push(`attach-file:${id}`);
    },
    attachSource: ({ reader, host }) => {
      const { key, name, owner } = host.source;
      const view = host.view?.getViewType() ?? null;
      events.push(
        `attach:${id}:${key}:${name}:owner=${owner}:${host.kind}:${view}:restored=${host.restored}`,
      );
      if (options.slot) {
        const mark = document.createElement("span");
        mark.dataset.probe = id;
        reader.slot("toolbar-end").append(mark);
      }
      return {
        [Symbol.dispose]: () => {
          events.push(`dispose:${id}:${key}:unloading=${host.unloading()}`);
        },
      };
    },
  };
}

function recorder(
  id: string,
  attached: Attached[],
  options: {
    readonly onDispose?: (host: ReaderHostContext) => void;
    readonly slot?: boolean;
  } = {},
): ReaderExtension {
  return {
    id,
    kinds: ["embed"],
    attach: ({ reader, host, subpath }) => {
      attached.push({
        id,
        subpath: subpath?.raw ?? null,
        restored: host.restored,
        kind: host.kind,
      });
      if (options.slot) {
        const mark = document.createElement("span");
        mark.dataset.probe = id;
        reader.slot("toolbar-start").append(mark);
      }
      return {
        [Symbol.dispose]: () => {
          options.onDispose?.(host);
        },
      };
    },
  };
}

export async function run(): Promise<ApiReport> {
  installStyles();
  const app = trialApp();
  const manifest = { id: "trial", version: "9.9.9-trial" } as PluginManifest;
  const plugin = new TrialPlugin(app, manifest);
  plugin.load();
  const attached: Attached[] = [];
  const unload: string[] = [];
  const reports: string[] = [];
  const events: string[] = [];
  const registration: PdfReaderRegistration = registerPdfReader(plugin, {
    viewType: "trial-pdf",
    engine: testEngine(),
    platform: TRIAL_PLATFORM,
    dateTime: (iso) => iso,
    report: (_error, where) => {
      reports.push(where.phase);
    },
    extensions: [
      sourceRecorder("source-option", events),
      {
        id: "option",
        kinds: ["embed"],
        attach: ({ host, subpath }) => {
          attached.push({
            id: "option",
            subpath: subpath?.raw ?? null,
            restored: host.restored,
            kind: host.kind,
          });
          return {
            [Symbol.dispose]: () => {
              unload.push(`dispose:option:${host.unloading()}`);
            },
          };
        },
      },
    ],
  });
  const { api } = registration;
  registration.setTakeover(true);
  const file = trialFile();

  const removeEarly = api.addExtension(
    recorder("early", attached, {
      onDispose: (host) => unload.push(`dispose:early:${host.unloading()}`),
    }),
  );
  const first = await embed(app, file, "#page=2");
  await within("first ready", first.reader.whenReady());

  let lateDisposed = 0;
  const removeLate = api.addExtension(
    recorder("late", attached, {
      slot: true,
      onDispose: () => {
        lateDisposed++;
      },
    }),
  );
  const second = await embed(app, file, "");
  await within("second ready", second.reader.whenReady());
  let md5Asked = 0;
  Object.assign(app.workspace, {
    getLeaf: () => ({ view: null, setViewState: async () => {} }),
  });
  await api.open(file, {
    md5: async () => {
      md5Asked++;
      return null;
    },
  });
  const readsAfter = async (link: string) => {
    await within(link, first.reader.navigate(link));
    await within(`settled after ${link}`, first.reader.settled());
    return md5Asked;
  };
  const passage = "#page=1&exact=no+such+text&prefix=&suffix=";
  const md5Reads = {
    noMd5InLink: await readsAfter(passage),
    md5InLink: await readsAfter(`${passage}&md5=01234567`),
  };

  const lateNodes = () =>
    document.querySelectorAll(
      '[data-zpr-slot="toolbar-start"] [data-probe="late"]',
    ).length;
  const before = lateNodes();
  removeLate();
  removeLate();
  const after = lateNodes();

  const twinNodes = () =>
    document.querySelectorAll(
      '[data-zpr-slot="toolbar-start"] [data-probe="twin"]',
    ).length;
  const removeFirstTwin = api.addExtension(
    recorder("twin", [], { slot: true }),
  );
  const removeSecondTwin = api.addExtension(
    recorder("twin", [], { slot: true }),
  );
  const twinBefore = twinNodes();
  removeFirstTwin();
  const twinAfterFirst = twinNodes();
  removeSecondTwin();
  const twinAfterBoth = twinNodes();

  await using document_ = await api.loadDocument(
    bytesSource("ok.pdf", NAVIGATION),
  );
  const loaded = { pages: document_.proxy.numPages };
  await using locked = await api.loadDocument(
    bytesSource("locked.pdf", LOCKED),
    { password: "zotlit" },
  );
  const unlocked = { pages: locked.proxy.numPages };
  const rejected = await api
    .loadDocument(bytesSource("bad.pdf", new TextEncoder().encode("not a pdf")))
    .then(
      () => ({ reason: "resolved" }),
      (error: unknown) => ({ reason: (error as { reason?: unknown }).reason }),
    );

  const sourceHost = document.createElement("div");
  addStyle(
    sourceHost,
    "position: fixed; top: 0; left: 0; width: 600px; height: 400px;",
  );
  document.body.append(sourceHost);
  const leaf = trialLeaf(app, plugin, sourceHost);
  Object.assign(app.workspace, { getLeaf: () => leaf });
  let reads = 0;
  const opened = await api.openSource({
    kind: "ranged",
    key: "cloud/navigation.pdf",
    name: "navigation.pdf",
    owner: "cloud",
    size: NAVIGATION.length,
    read: async (offset, length) => {
      reads++;
      return NAVIGATION.slice(offset, offset + length);
    },
  });
  const shown = registration.readerOf(leaf.view);
  if (!shown) throw new Error("openSource showed no reader");
  await within("source ready", shown.whenReady());
  const openedSource = {
    status: shown.state.get().status,
    pages: shown.document.get()?.proxy.numPages ?? null,
    title: leaf.view.getDisplayText(),
    returned: opened === shown,
    reads,
  };

  const pendingHost = document.createElement("div");
  addStyle(
    pendingHost,
    "position: fixed; top: 0; left: 0; width: 600px; height: 400px;",
  );
  document.body.append(pendingHost);
  const pendingLeaf = trialLeaf(app, plugin, pendingHost);
  Object.assign(app.workspace, { getLeaf: () => pendingLeaf });
  const arrived = Promise.withResolvers<void>();
  const readable = Promise.withResolvers<void>();
  let report: ((progress: SourceProgress) => void) | undefined;
  api.addSourceResolver({
    owner: "slow",
    resolve: async (key, _signal, progress) => {
      report = progress;
      progress?.({
        from: "Trial Cloud",
        received: 2_500_000,
        total: 13_000_000,
      });
      await arrived.promise;
      return {
        kind: "ranged",
        key,
        name: "navigation.pdf",
        size: NAVIGATION.length,
        read: async (offset, length) => {
          await readable.promise;
          return NAVIGATION.slice(offset, offset + length);
        },
      };
    },
  });
  const pendingOpened = await api.openPending({
    key: "slow/navigation.pdf",
    name: "navigation.pdf",
    owner: "slow",
    ownerName: "Trial",
  });
  const pendingWaiting = sourceStatusOf(pendingHost);
  arrived.resolve();
  for (
    let tries = 0;
    tries < 250 && registration.readerOf(pendingLeaf.view) === null;
    tries++
  )
    await new Promise((resolve) => setTimeout(resolve, 20));
  const pendingReader = registration.readerOf(pendingLeaf.view);
  if (!pendingReader) throw new Error("openPending showed no reader");
  report?.({ from: "Trial Cloud", received: 1_000, held: 1_000 });
  const reported = sourceStatusOf(pendingHost);
  readable.resolve();
  await within("pending ready", pendingReader.whenReady());
  const pending = {
    opened: pendingOpened,
    waiting: pendingWaiting,
    reported,
    ready: sourceStatusOf(pendingHost),
    title: pendingLeaf.view.getDisplayText(),
    pages: pendingReader?.document.get()?.proxy.numPages ?? null,
  };
  await (pendingLeaf.view as ItemView).close();
  pendingHost.remove();

  api.addExtension(sourceRecorder("source-early", events));
  api.addExtension({
    id: "file-only",
    attach: () => {
      events.push("attach-file:file-only");
    },
  });
  const removeGone = api.addExtension(sourceRecorder("source-gone", events));
  const shelfHost = document.createElement("div");
  addStyle(
    shelfHost,
    "position: fixed; top: 0; left: 0; width: 600px; height: 400px;",
  );
  document.body.append(shelfHost);
  const shelfLeaf = trialLeaf(app, plugin, shelfHost);
  Object.assign(app.workspace, { getLeaf: () => shelfLeaf });
  const shelf = await api.openSource(bytesSource("shelf.pdf", NAVIGATION));
  if (!shelf) throw new Error("openSource showed no second reader");
  api.addExtension(sourceRecorder("source-late", events, { slot: true }));
  const lateMarks = () =>
    document.querySelectorAll(
      '[data-zpr-slot="toolbar-end"] [data-probe="source-late"]',
    ).length;
  const marksOpen = lateMarks();
  removeGone();
  await (shelfLeaf.view as ItemView).close();
  const marksAfterClose = lateMarks();
  shelfHost.remove();

  api.onClose(() => {
    unload.push("close:throws");
    throw new Error("close listener fails");
  });
  api.onClose(() => {
    unload.push("close");
    removeEarly();
  });
  const identity = {
    pdfjsBuild: api.pdfjsBuild,
    viewType: api.viewType,
    readerOfNull: api.readerOf(null) === null,
  };
  plugin.unload();
  const sourceAfterUnload = { connected: shown.root.isConnected };
  const sourceExtensions = {
    events,
    marks: {
      open: marksOpen,
      afterClose: marksAfterClose,
      afterUnload: lateMarks(),
    },
  };
  sourceHost.remove();
  first.containerEl.remove();
  second.containerEl.remove();
  return {
    identity,
    attached,
    lateNodes: { before, after },
    lateDisposed,
    twinNodes: {
      before: twinBefore,
      afterFirst: twinAfterFirst,
      afterBoth: twinAfterBoth,
    },
    loaded,
    unlocked,
    rejected,
    openedSource,
    md5Reads,
    pending,
    sourceExtensions,
    sourceAfterUnload,
    unload,
    reports,
  };
}
