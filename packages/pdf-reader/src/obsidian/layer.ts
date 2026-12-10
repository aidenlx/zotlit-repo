import type {
  DocumentSource,
  ExtensionContext,
  LiveExtensions,
  PdfEngine,
  PdfReader,
  ReaderExtension,
  ReaderHost,
  SurfaceKind,
} from "#/core/index.ts";
import type { PdfReaderView, PdfSourceView } from "#/obsidian/view.ts";
import type { App, Component, TFile, WorkspaceLeaf } from "obsidian";

import type { KeptValues, ReaderSourceContext } from "@zotlit/reader-api";

import { mountExtensible, mountReader } from "#/core/index.ts";
import { obsidianHost } from "#/obsidian/host.ts";
import { vaultSource } from "#/obsidian/source.ts";

export interface ObsidianHostContext {
  readonly kind: SurfaceKind;
  readonly app: App;
  readonly file: TFile;
  readonly view: PdfReaderView | null;
  readonly component: Component;
  readonly sourcePath: string | null;
  readonly restored: boolean;
  readonly kept: KeptValues;
  unloading(): boolean;
}

export interface ObsidianExtension extends ReaderExtension<ObsidianHostContext> {
  attachSource?(
    context: ExtensionContext<ReaderSourceContext>,
  ): Disposable | void;
}

export interface MountRequest {
  readonly element: HTMLElement;
  readonly kind: SurfaceKind;
  readonly file: TFile;
  readonly view: PdfReaderView | null;
  readonly component: Component;
  readonly sourcePath: string | null;
  readonly restored: boolean;
  readonly kept: KeptValues;
  readonly subpath: string | null;
}

export interface Mounted extends Disposable {
  readonly reader: PdfReader;
}

export interface ReaderLayer {
  readonly app: App;
  readonly viewType: string;
  readonly displayName: string;
  readonly icon: string;
  readonly engine: PdfEngine;
  readonly t: ReaderHost["t"];
  readonly report: ReaderHost["report"];
  unloading(): boolean;
  claimRestored(leaf: WorkspaceLeaf): boolean;
  claimSource(leaf: WorkspaceLeaf): DocumentSource | null;
  mount(request: MountRequest): Mounted | null;
  mountSource(
    element: HTMLElement,
    source: DocumentSource,
    view: PdfSourceView,
  ): Mounted | null;
}

export interface LayerOptions {
  readonly app: App;
  readonly viewType: string;
  readonly displayName: string;
  readonly icon: string;
  readonly engine: PdfEngine;
  readonly extensions: readonly ObsidianExtension[];
  readonly t: ReaderHost["t"];
  readonly report: ReaderHost["report"];
  readonly foundOpen: ReadonlySet<WorkspaceLeaf>;
}

export interface OwnedLayer extends ReaderLayer, Disposable {
  addExtension(extension: ObsidianExtension): () => void;
  onClose(listener: () => void): () => void;
  offerSource(leaf: WorkspaceLeaf, source: DocumentSource): () => void;
}

interface LiveReader {
  readonly extensions: LiveExtensions<ObsidianHostContext>;
  readonly hostContext: ObsidianHostContext;
}

export function makeLayer(options: LayerOptions): OwnedLayer {
  const readers = new Map<PdfReader, LiveReader>();
  const sourceReaders = new Set<PdfReader>();
  const offers = new Map<WorkspaceLeaf, DocumentSource>();
  const extensions = new Set(options.extensions);
  const closeListeners = new Set<() => void>();
  const foundOpen = new WeakSet(options.foundOpen);
  let unloading = false;
  const layer: OwnedLayer = {
    app: options.app,
    viewType: options.viewType,
    displayName: options.displayName,
    icon: options.icon,
    engine: options.engine,
    t: options.t,
    report: options.report,
    unloading: () => unloading,
    claimRestored: (leaf) => foundOpen.delete(leaf),
    claimSource: (leaf) => {
      const source = offers.get(leaf) ?? null;
      offers.delete(leaf);
      return source;
    },
    mount: (request) => {
      if (unloading) return null;
      const { app } = options;
      const hostContext: ObsidianHostContext = {
        kind: request.kind,
        app,
        file: request.file,
        view: request.view,
        component: request.component,
        sourcePath: request.sourcePath,
        restored: request.restored,
        kept: request.kept,
        unloading: () => unloading,
      };
      const mounted = mountExtensible<ObsidianHostContext>(request.element, {
        engine: options.engine,
        source: vaultSource(app, request.file),
        host: obsidianHost(layer, {
          file: request.file,
          sourcePath: request.sourcePath,
          element: request.element,
        }),
        hostContext,
        kind: request.kind,
        subpath: request.subpath,
        extensions: [...extensions],
        deferUntilVisible: true,
      });
      const { reader } = mounted;
      readers.set(reader, { extensions: mounted.extensions, hostContext });
      return {
        reader,
        [Symbol.dispose]: () => {
          readers.delete(reader);
          reader[Symbol.dispose]();
        },
      };
    },
    mountSource: (element, source) => {
      if (unloading) return null;
      const reader = mountReader(element, {
        engine: options.engine,
        source,
        host: obsidianHost(layer, { file: null, sourcePath: null, element }),
        hostContext: null,
        kind: "view",
        deferUntilVisible: true,
      });
      sourceReaders.add(reader);
      return {
        reader,
        [Symbol.dispose]: () => {
          sourceReaders.delete(reader);
          reader[Symbol.dispose]();
        },
      };
    },
    offerSource: (leaf, source) => {
      offers.set(leaf, source);
      return () => {
        if (offers.get(leaf) === source) offers.delete(leaf);
      };
    },
    addExtension: (extension) => {
      if (extensions.has(extension)) return () => {};
      extensions.add(extension);
      for (const live of readers.values()) {
        live.extensions.add(extension, {
          host: { ...live.hostContext, restored: true },
          subpath: null,
        });
      }
      return () => {
        if (!extensions.delete(extension)) return;
        for (const live of readers.values()) live.extensions.remove(extension);
      };
    },
    onClose: (listener) => {
      closeListeners.add(listener);
      return () => {
        closeListeners.delete(listener);
      };
    },
    [Symbol.dispose]: () => {
      unloading = true;
      for (const listener of closeListeners) {
        try {
          listener();
        } catch (error) {
          options.report(error, { phase: "close" });
        }
      }
      closeListeners.clear();
      using stack = new DisposableStack();
      for (const reader of readers.keys()) stack.use(reader);
      for (const reader of sourceReaders) stack.use(reader);
      readers.clear();
      sourceReaders.clear();
    },
  };
  return layer;
}
