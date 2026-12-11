import type { PdfReader } from "#/core/index.ts";
import type {
  ClosingViewStateResult,
  EmbedComponent,
  EmbedCreator,
  EmbedRegistry,
  ViewRegistry,
} from "#/obsidian/private.ts";
import type { PdfReaderRegistration } from "#/obsidian/register.ts";
import type {
  App,
  ItemView,
  PluginManifest,
  TFile,
  View,
  ViewCreator,
  ViewState,
  WorkspaceLeaf,
} from "obsidian";
import { Plugin, TFile as StandInFile } from "obsidian";

import { setMockPlatform } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import type { ReaderExtension, ReaderHostContext } from "@zotlit/reader-api";

import { registerPdfReader } from "#/obsidian/register.ts";
import { fixturePdf } from "#test/fixtures.ts";
import { bytesSource } from "#test/pdf.ts";
import { addStyle, installStyles, testEngine, within } from "#test/reader.ts";

const NAVIGATION = fixturePdf("pdf-reader/navigation.pdf");

interface Attached {
  readonly id: string;
  readonly subpath: string | null;
  readonly restored: boolean;
  readonly kind: string;
}

export interface ApiReport {
  readonly identity: {
    readonly api: { readonly major: number; readonly minor: number };
    readonly readerVersion: string;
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
  readonly rejected: { readonly reason: unknown };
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

export class TrialPlugin extends Plugin {
  readonly views = new Map<string, ViewCreator>();

  registerView(type: string, creator: ViewCreator): void {
    this.views.set(type, creator);
  }
}

export function trialApp(): App {
  const views: ViewRegistry & {
    typeByExtension: Record<string, string>;
  } = {
    typeByExtension: { pdf: "pdf" },
    registerExtensions(extensions, viewType) {
      for (const extension of extensions)
        this.typeByExtension[extension] = viewType;
    },
    unregisterExtensions(extensions) {
      for (const extension of extensions)
        delete this.typeByExtension[extension];
    },
  };
  const embeds: EmbedRegistry & {
    embedByExtension: Record<string, EmbedCreator>;
  } = {
    embedByExtension: {},
    registerExtension(extension, creator) {
      this.embedByExtension[extension] = creator;
    },
    unregisterExtension(extension) {
      delete this.embedByExtension[extension];
    },
  };
  const stored = new Map<string, unknown>();
  const app = {
    viewRegistry: views,
    embedRegistry: embeds,
    workspace: {
      getActiveViewOfType: () => null,
      getLeavesOfType: () => [],
      on: () => ({}),
      offref: () => {},
    },
    vault: {
      readBinary: async () => NAVIGATION.slice().buffer,
      on: () => ({}),
      offref: () => {},
    },
    fileManager: { generateMarkdownLink: () => "" },
    loadLocalStorage: (key: string) => stored.get(key) ?? null,
    saveLocalStorage: (key: string, value: unknown) => {
      stored.set(key, value);
    },
  };
  return Object.assign({} satisfies Partial<App> as App, app);
}

export function trialLeaf(
  app: App,
  plugin: TrialPlugin,
  host: HTMLElement,
): WorkspaceLeaf {
  const leaf = {} satisfies Partial<WorkspaceLeaf> as WorkspaceLeaf;
  const show = (view: View | null) => Object.assign(leaf, { view });
  Object.assign(leaf, {
    app,
    setViewState: async (state: ViewState, eState?: unknown) => {
      const shown: View | undefined = leaf.view;
      const view = (
        shown?.getViewType() === state.type
          ? shown
          : plugin.views.get(state.type)!(leaf)
      ) as ItemView;
      addStyle(view.contentEl, "width: 100%; height: 100%;");
      host.append(view.contentEl);
      const result: ClosingViewStateResult = { history: false };
      await view.setState(state.state ?? {}, result);
      if (result.close) {
        view.contentEl.remove();
        show(null);
        return;
      }
      show(view);
      if (eState) view.setEphemeralState(eState);
    },
  });
  return leaf;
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
  setMockPlatform({ isMacOS: false, isDesktopApp: true });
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
    api: api.api,
    readerVersion: api.readerVersion,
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
    rejected,
    openedSource,
    sourceExtensions,
    sourceAfterUnload,
    unload,
    reports,
  };
}
