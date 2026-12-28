import type {
  DocumentSource,
  ExtensionContext,
  LiveExtensions,
  EnginePlatform,
  PdfEngine,
  PdfReader,
  ReaderExtension,
  ReaderHost,
  ReaderPlace,
  SurfaceKind,
  WatchedSource,
} from "#/core/index.ts";
import type { FrontTurn } from "#/obsidian/front-first.ts";
import type { SavedSource } from "#/obsidian/source-state.ts";
import type { PdfSourceView } from "#/obsidian/source-view.ts";
import type { PdfReaderView } from "#/obsidian/view.ts";
import type { App, Component, TFile, WorkspaceLeaf } from "obsidian";

import type {
  KeptValues,
  ReaderSourceContext,
  ShownPdf,
  SourceResolver,
} from "@zotlit/reader-api";

import { mountExtensible } from "#/core/index.ts";
import { makeFrontFirst } from "#/obsidian/front-first.ts";
import { obsidianHost } from "#/obsidian/host.ts";
import { servesRanges } from "#/obsidian/ranges.ts";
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
  readonly place?: ReaderPlace | null;
}

export type SourceOffer =
  | {
      readonly kind: "source";
      readonly value: DocumentSource;
      readonly subpath: string | null;
    }
  | {
      readonly kind: "pending";
      readonly saved: SavedSource;
      readonly subpath: string | null;
    };

export interface Mounted extends Disposable {
  readonly reader: PdfReader;
}

export interface MountedSource extends Mounted, FrontTurn {}

export interface ReaderPlatform extends EnginePlatform {
  readonly isMobile: boolean;
  readonly isDesktopApp: boolean;
}

export type LinkAddress = (pdf: ShownPdf, subpath: string) => string | null;

export interface ReaderLayer {
  readonly app: App;
  readonly platform: ReaderPlatform;
  readonly viewType: string;
  readonly displayName: string;
  readonly icon: string;
  readonly engine: PdfEngine;
  readonly t: ReaderHost["t"];
  readonly dateTime: ReaderHost["dateTime"];
  readonly report: ReaderHost["report"];
  readonly log: NonNullable<ReaderHost["log"]>;
  unloading(): boolean;
  claimRestored(leaf: WorkspaceLeaf): boolean;
  claimSource(leaf: WorkspaceLeaf): SourceOffer | null;
  resolverOf(owner: string): SourceResolver | null;
  onResolvers(listener: () => void): () => void;
  addressOf: LinkAddress;
  mount(request: MountRequest): Mounted | null;
  mountSource(request: SourceMountRequest): MountedSource | null;
  /** The source of a vault file, for a reader or a static embed. */
  vaultSource(file: TFile): WatchedSource;
}

export interface SourceMountRequest {
  readonly element: HTMLElement;
  readonly source: DocumentSource;
  readonly view: PdfSourceView;
  readonly restored: boolean;
  readonly subpath: string | null;
  readonly place?: ReaderPlace | null;
}

export interface LayerOptions {
  readonly app: App;
  readonly platform: ReaderPlatform;
  readonly viewType: string;
  readonly displayName: string;
  readonly icon: string;
  readonly engine: PdfEngine;
  readonly extensions: readonly ObsidianExtension[];
  readonly t: ReaderHost["t"];
  readonly dateTime: ReaderHost["dateTime"];
  readonly report: ReaderHost["report"];
  readonly log: NonNullable<ReaderHost["log"]>;
  readonly foundOpen: ReadonlySet<WorkspaceLeaf>;
  /**
   * A vault file of at least 2 KiB, such as the plugin's `main.js`, whose
   * resource URL tells whether Obsidian Mobile serves ranges of a file. The
   * check reads two small ranges of it once a session, so it never asks for a
   * large PDF on a server that would answer with the whole file. Without it,
   * the check reads the PDF that is opening.
   */
  readonly rangeProbe?: string;
}

export interface OwnedLayer extends ReaderLayer, Disposable {
  addExtension(extension: ObsidianExtension): () => void;
  onClose(listener: () => void): () => void;
  offerSource(leaf: WorkspaceLeaf, offer: SourceOffer): () => void;
  /** For each reader of the file, open now or later. */
  setMd5Of(file: TFile, md5: ReadMd5): void;
  addSourceResolver(resolver: SourceResolver): () => void;
  addressLinks(address: LinkAddress): () => void;
}

type ReadMd5 = NonNullable<WatchedSource["readMd5"]>;

interface LiveReader<H> {
  readonly extensions: LiveExtensions<H>;
  readonly hostContext: H;
}

function attachLate<H>(
  readers: ReadonlyMap<PdfReader, LiveReader<H>>,
  extension: ReaderExtension<H>,
): void {
  for (const live of readers.values()) {
    live.extensions.add(extension, {
      host: { ...live.hostContext, restored: true },
      subpath: null,
    });
  }
}

function sourceSide(
  extension: ObsidianExtension,
): ReaderExtension<ReaderSourceContext> | null {
  if (!extension.attachSource) return null;
  return {
    id: extension.id,
    ...(extension.kinds ? { kinds: extension.kinds } : {}),
    attach: (context) => extension.attachSource?.(context),
  };
}

export function makeLayer(options: LayerOptions): OwnedLayer {
  const readers = new Map<PdfReader, LiveReader<ObsidianHostContext>>();
  const sourceReaders = new Map<PdfReader, LiveReader<ReaderSourceContext>>();
  const offers = new Map<WorkspaceLeaf, SourceOffer>();
  const extensions = new Set(options.extensions);
  const sourceSides = new Map<
    ObsidianExtension,
    ReaderExtension<ReaderSourceContext>
  >();
  for (const extension of extensions) {
    const side = sourceSide(extension);
    if (side) sourceSides.set(extension, side);
  }
  const closeListeners = new Set<() => void>();
  const resolvers = new Map<string, SourceResolver[]>();
  const resolverListeners = new Set<() => void>();
  const addresses = new Set<LinkAddress>();
  const foundOpen = new WeakSet(options.foundOpen);
  const frontFirst = makeFrontFirst();
  let unloading = false;
  let ranges: Promise<boolean> | null = null;
  const rangesOf = (file: TFile): Promise<boolean> => {
    const { adapter } = options.app.vault;
    ranges ??= servesRanges(
      adapter.getResourcePath(options.rangeProbe ?? file.path),
    ).then(
      (served) => {
        options.log({
          level: "info",
          area: "source",
          message: served
            ? "Obsidian serves ranges of a vault file"
            : "Obsidian serves only whole vault files",
          fields: {},
        });
        return served;
      },
      (error: unknown) => {
        ranges = null;
        options.report(error, { phase: "ranges" });
        return false;
      },
    );
    return ranges;
  };
  const md5s = new WeakMap<TFile, ReadMd5>();
  const sourceOf = (file: TFile): WatchedSource =>
    Object.assign(
      vaultSource(options.app, file, () => rangesOf(file)),
      { readMd5: async () => (await md5s.get(file)?.()) ?? null },
    );
  const layer: OwnedLayer = {
    app: options.app,
    viewType: options.viewType,
    displayName: options.displayName,
    icon: options.icon,
    engine: options.engine,
    t: options.t,
    platform: options.platform,
    dateTime: options.dateTime,
    report: options.report,
    log: options.log,
    unloading: () => unloading,
    claimRestored: (leaf) => foundOpen.delete(leaf),
    claimSource: (leaf) => {
      const offer = offers.get(leaf) ?? null;
      offers.delete(leaf);
      return offer;
    },
    resolverOf: (owner) => resolvers.get(owner)?.at(-1) ?? null,
    onResolvers: (listener) => {
      resolverListeners.add(listener);
      return () => {
        resolverListeners.delete(listener);
      };
    },
    addressOf: (pdf, subpath) => {
      for (const address of addresses) {
        const found = address(pdf, subpath);
        if (found !== null) return found;
      }
      return null;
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
        source: sourceOf(request.file),
        host: obsidianHost(layer, {
          pdf: { file: request.file },
          sourcePath: request.sourcePath,
          element: request.element,
        }),
        hostContext,
        kind: request.kind,
        subpath: request.subpath,
        place: request.place,
        extensions: [...extensions],
        deferUntilVisible: request.kind !== "view",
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
    vaultSource: sourceOf,
    mountSource: ({ element, source, view, restored, subpath, place }) => {
      if (unloading) return null;
      const { key, name, owner = null } = source;
      const hostContext: ReaderSourceContext = {
        kind: "view",
        source: { key, name, owner },
        view,
        restored,
        unloading: () => unloading,
      };
      let own: PdfReader | null = null;
      const mounted = mountExtensible<ReaderSourceContext>(element, {
        engine: options.engine,
        source: frontFirst.readsAfterFront(source, () => own),
        host: obsidianHost(layer, {
          pdf: { source: hostContext.source },
          sourcePath: null,
          element,
        }),
        hostContext,
        kind: "view",
        subpath,
        place,
        extensions: [...sourceSides.values()],
      });
      const { reader } = mounted;
      own = reader;
      const turn = frontFirst.track(reader);
      sourceReaders.set(reader, {
        extensions: mounted.extensions,
        hostContext,
      });
      return {
        reader,
        setLoading: turn.setLoading,
        [Symbol.dispose]: () => {
          turn[Symbol.dispose]();
          sourceReaders.delete(reader);
          reader[Symbol.dispose]();
        },
      };
    },
    offerSource: (leaf, offer) => {
      offers.set(leaf, offer);
      return () => {
        if (offers.get(leaf) === offer) offers.delete(leaf);
      };
    },
    setMd5Of: (file, md5) => {
      md5s.set(file, md5);
    },
    addSourceResolver: (resolver) => {
      const stack = resolvers.get(resolver.owner) ?? [];
      resolvers.set(resolver.owner, [...stack, resolver]);
      for (const listener of resolverListeners) listener();
      let added = true;
      return () => {
        if (!added) return;
        added = false;
        const current = resolvers.get(resolver.owner) ?? [];
        const index = current.lastIndexOf(resolver);
        resolvers.set(
          resolver.owner,
          current.filter((_, at) => at !== index),
        );
      };
    },
    addressLinks: (address) => {
      addresses.add(address);
      return () => {
        addresses.delete(address);
      };
    },
    addExtension: (extension) => {
      if (extensions.has(extension)) return () => {};
      extensions.add(extension);
      attachLate(readers, extension);
      const side = sourceSide(extension);
      if (side) {
        sourceSides.set(extension, side);
        attachLate(sourceReaders, side);
      }
      return () => {
        if (!extensions.delete(extension)) return;
        sourceSides.delete(extension);
        for (const live of readers.values()) live.extensions.remove(extension);
        if (!side) return;
        for (const live of sourceReaders.values()) live.extensions.remove(side);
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
      for (const reader of sourceReaders.keys()) stack.use(reader);
      readers.clear();
      sourceReaders.clear();
    },
  };
  return layer;
}
