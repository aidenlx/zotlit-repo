import type {
  DocumentSource,
  Observable,
  PdfEngine,
  PdfjsDataSource,
  PdfReader,
  ReaderHost,
} from "#/core/index.ts";
import type {
  LinkAddress,
  ObsidianExtension,
  ReaderPlatform,
} from "#/obsidian/layer.ts";
import type { EmbedRoute, TakeoverState } from "#/obsidian/takeover.ts";
import type {
  PaneType,
  Plugin,
  TFile,
  ViewState,
  WorkspaceLeaf,
} from "obsidian";
import { View } from "obsidian";

import type {
  PendingSource,
  ReaderApi,
  SourceResolver,
} from "@zotlit/reader-api";

import { createPdfEngine, englishStrings } from "#/core/index.ts";
import { pdfjsBuild } from "#/generated/pdfjs-build.ts";
import { makeReaderApi } from "#/obsidian/api.ts";
import { PdfEmbed } from "#/obsidian/embed.ts";
import { makeLayer } from "#/obsidian/layer.ts";
import { parseSavedSource } from "#/obsidian/source-state.ts";
import { PdfSourceView, sourceViewCreator } from "#/obsidian/source-view.ts";
import { makeTakeover } from "#/obsidian/takeover.ts";
import { PdfReaderView, viewCreator } from "#/obsidian/view.ts";

interface PdfReaderBase {
  readonly platform: ReaderPlatform;
  readonly viewType: string;
  readonly displayName?: string;
  readonly icon?: string;
  readonly extensions?: readonly ObsidianExtension[];
  readonly t?: ReaderHost["t"];
  readonly dateTime: ReaderHost["dateTime"];
  readonly report?: ReaderHost["report"];
  readonly log?: ReaderHost["log"];
}

export type PdfReaderOptions = PdfReaderBase &
  (
    | { readonly engine: PdfEngine; readonly data?: never }
    | { readonly data: PdfjsDataSource; readonly engine?: never }
  );

export interface OpenOptions {
  readonly subpath?: string;
  readonly pane?: PaneType | boolean;
  readonly active?: boolean;
}

export interface FileOpenOptions extends OpenOptions {
  readonly md5?: () => Promise<string | null>;
}

export interface PdfReaderRegistration {
  readonly viewType: string;
  readonly engine: PdfEngine;
  readonly takeover: Observable<TakeoverState>;
  setTakeover(on: boolean): TakeoverState;
  open(file: TFile, options?: FileOpenOptions): Promise<PdfReaderView | null>;
  openSource(
    source: DocumentSource,
    options?: OpenOptions,
  ): Promise<PdfSourceView | null>;
  openPending(
    source: PendingSource,
    options?: OpenOptions,
  ): Promise<PdfSourceView | null>;
  views(): readonly PdfReaderView[];
  readerOf(view: View | null | undefined): PdfReader | null;
  addExtension(extension: ObsidianExtension): () => void;
  onClose(listener: () => void): () => void;
  routeEmbeds(route: EmbedRoute): () => void;
  addSourceResolver(resolver: SourceResolver): () => void;
  addressLinks(address: LinkAddress): () => void;
  readonly api: ReaderApi;
}

const englishT: ReaderHost["t"] = (key, vars = {}) =>
  Object.entries(vars).reduce<string>(
    (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
    englishStrings[key],
  );

export function registerPdfReader(
  plugin: Plugin,
  options: PdfReaderOptions,
): PdfReaderRegistration {
  const { app } = plugin;
  const { viewType, log = () => {} } = options;
  const owned = new DisposableStack();
  const engine =
    options.data === undefined
      ? options.engine
      : owned.use(
          createPdfEngine({
            idPrefix: plugin.manifest.id,
            platform: options.platform,
            data: options.data,
            log,
          }),
        );
  const report: ReaderHost["report"] =
    options.report ??
    ((error, where) => {
      console.error("PDF reader", where, error);
    });
  const layer = makeLayer({
    app,
    viewType,
    displayName: options.displayName ?? "PDF",
    icon: options.icon ?? "lucide-file-text",
    engine,
    extensions: options.extensions ?? [],
    t: options.t ?? englishT,
    platform: options.platform,
    dateTime: options.dateTime,
    report,
    log,
    foundOpen: new Set(
      app.workspace
        .getLeavesOfType(viewType)
        .filter((leaf) => !leaf.isDeferred),
    ),
    ...(plugin.manifest.dir
      ? { rangeProbe: `${plugin.manifest.dir}/main.js` }
      : {}),
  });
  const takeover = owned.use(
    makeTakeover(app, {
      viewType,
      creator: (context, file, subpath) =>
        new PdfEmbed({ layer, context, file, subpath }),
      report,
    }),
  );
  owned.use(layer);
  const sourceViewType = `${viewType}-source`;
  const ours = (view: View | null | undefined): view is PdfReaderView =>
    view instanceof PdfReaderView && view.getViewType() === viewType;
  const oursSource = (view: View | null | undefined): view is PdfSourceView =>
    view instanceof PdfSourceView && view.getViewType() === sourceViewType;
  const isActive = (leaf: WorkspaceLeaf) =>
    leaf === app.workspace.getActiveViewOfType(View)?.leaf;
  const openIn = async (
    leaf: WorkspaceLeaf,
    state: ViewState,
    {
      active = isActive(leaf),
      subpath,
    }: Pick<OpenOptions, "active" | "subpath">,
  ) => {
    await leaf.setViewState(
      { ...state, active },
      subpath ? { subpath } : undefined,
    );
    // Obsidian activates a leaf that is active already without selecting its tab, so the tab that revealLeaf showed last stays in front.
    if (active) await app.workspace.revealLeaf(leaf);
  };

  plugin.registerView(viewType, viewCreator(layer));
  plugin.registerView(sourceViewType, sourceViewCreator(layer, sourceViewType));
  plugin.register(() => owned.dispose());

  const registration: Omit<PdfReaderRegistration, "api"> = {
    viewType,
    engine,
    takeover: takeover.state,
    setTakeover: (on) => takeover.set(on),
    open: async (file, { md5, ...open } = {}) => {
      if (md5) layer.setMd5Of(file, md5);
      const leaf = app.workspace.getLeaf(open.pane ?? false);
      await openIn(leaf, { type: viewType, state: { file: file.path } }, open);
      return ours(leaf.view) ? leaf.view : null;
    },
    openSource: async (source, open = {}) => {
      const leaf = app.workspace.getLeaf(open.pane ?? false);
      const withdraw = layer.offerSource(leaf, {
        kind: "source",
        value: source,
        subpath: open.subpath ?? null,
      });
      try {
        await openIn(leaf, { type: sourceViewType }, { active: open.active });
      } finally {
        withdraw();
      }
      return oursSource(leaf.view) ? leaf.view : null;
    },
    openPending: async (source, open = {}) => {
      const saved = parseSavedSource({ source });
      if (!saved) return null;
      const leaf = app.workspace.getLeaf(open.pane ?? false);
      const withdraw = layer.offerSource(leaf, {
        kind: "pending",
        saved,
        subpath: open.subpath ?? null,
      });
      try {
        await openIn(leaf, { type: sourceViewType }, { active: open.active });
      } finally {
        withdraw();
      }
      return oursSource(leaf.view) ? leaf.view : null;
    },
    views: () =>
      app.workspace
        .getLeavesOfType(viewType)
        .map((leaf) => leaf.view)
        .filter(ours),
    readerOf: (view) => (ours(view) || oursSource(view) ? view.reader : null),
    addExtension: (extension) => layer.addExtension(extension),
    onClose: (listener) => layer.onClose(listener),
    routeEmbeds: (route) => takeover.routeEmbeds(route),
    addSourceResolver: (resolver) => layer.addSourceResolver(resolver),
    addressLinks: (address) => layer.addressLinks(address),
  };
  return {
    ...registration,
    api: makeReaderApi(registration, pdfjsBuild),
  };
}
