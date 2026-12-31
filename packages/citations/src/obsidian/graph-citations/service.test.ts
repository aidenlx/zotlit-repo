import type { CitationOccurrence } from "#obsidian/citation-index/scan.ts";
import type { CitationIndexEvent } from "#obsidian/citation-index/service.ts";
import type { CitationPopoverShape } from "#obsidian/citation-popover/service.ts";
import type { NavigationPane } from "#obsidian/citekey-navigation/index.ts";
import { it } from "@effect/vitest";
import {
  Context,
  Deferred,
  Effect,
  Exit,
  Layer,
  Option,
  Scope,
  Stream,
} from "effect";
import { TestClock } from "effect/testing";
import { around } from "monkey-around";
import type {
  App,
  EventRef,
  GraphColor,
  GraphData,
  GraphDrawnNode,
  GraphLinkSprite,
  GraphOptions,
  GraphTextStyle,
  GraphTextContainer,
  GraphTextDisplay,
  HoverPopover,
  Plugin,
  WorkspaceLeaf,
} from "obsidian";
import { PopoverState, TFile, debounce } from "obsidian";
import type { Mock } from "vitest";
import { afterEach, beforeEach, describe, expect, vi } from "vitest";

import { layerTestObsidianEnv } from "@zotlit/obsidian-kit/__fixtures__/obsidian-env.ts";
import { settingsOf } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import type { ToggleComponent } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
// @vitest-environment happy-dom
import { Menu } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import type { CliHost } from "@zotlit/obsidian-kit/cli-command.ts";
import { layerMetadataCacheFrom } from "@zotlit/obsidian-kit/obsidian-metadata-cache.ts";
import { layerWorkspaceFrom } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import type { RunningVersion } from "@zotlit/obsidian-kit/plugin-host.ts";
import {
  makePluginHost,
  PluginHost,
} from "@zotlit/obsidian-kit/plugin-host.ts";
import { ShowInLibrary } from "@zotlit/obsidian-kit/show-in-library.ts";
import { testEvent } from "@zotlit/plugin-kernel/__fixtures__/event-stream.ts";
import { layerBuiltGraph } from "@zotlit/plugin-kernel/__fixtures__/graph-built.ts";
import { forwardLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import {
  GraphBuilt,
  makeGraphBuilt,
} from "@zotlit/plugin-kernel/graph-built.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { Settings } from "@zotlit/plugin-services/core/settings/schema.ts";
import { LibraryScope } from "@zotlit/plugin-services/obsidian/library-scope/service.ts";
import {
  cache,
  createNoteHost,
  noteIndexOver,
} from "@zotlit/plugin-services/obsidian/note-index/__fixtures__.ts";
import { NoteIndex } from "@zotlit/plugin-services/obsidian/note-index/service.ts";
import { lookupAnswerFor } from "@zotlit/zotero-reads/__fixtures__/citation-lookup.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type { ZoteroReadsEvent } from "@zotlit/zotero-reads/client/service.ts";
import type { CitationLookupAnswer } from "@zotlit/zotero-reads/contract/citation-lookup.ts";
import type { CitekeyResolution } from "@zotlit/zotero-reads/contract/citation-lookup.ts";
import { DbUnavailable } from "@zotlit/zotero-reads/contract/rpc.ts";
import type { WorkLabelSource } from "@zotlit/zotero-reads/contract/rpc.ts";

import type { LinkMap } from "./adapter.ts";
import { citedWorkNodeId } from "./adapter.ts";
import { GRAPH_CORE_PLUGIN_ID } from "./install.ts";
import { GraphCitations, layerGraphCitations } from "./service.ts";

import { changeSignal } from "#__fixtures__/change-signal.ts";
import { CitationLookupStub } from "#__fixtures__/citation-index/citation-lookup.ts";
import {
  FakeColorGroupSection,
  FakeControlSection,
  isColorGroups,
} from "#__fixtures__/graph-citations/test-double.ts";
import {
  graphNode,
  themeStates,
  themeStatesNothing,
} from "#__fixtures__/graph-citations/test-stub.ts";
import { settingsFeed } from "#__fixtures__/settings.ts";
import { CitationLookup } from "#obsidian/citation-index/lookup-service.ts";
import { CitationIndex } from "#obsidian/citation-index/service.ts";
import { CitationPopover } from "#obsidian/citation-popover/service.ts";
import { CitekeyEditor } from "#obsidian/citekey-editor/service.ts";

const DEFAULT_COLOR = { a: 1, rgb: 0xe8622c };

const warn = vi.hoisted(() => vi.fn());
let forwarding: Disposable;
beforeEach(() => {
  forwarding = forwardLogRecords((record) => {
    if (record.level === "warning") warn(record.rawMessage, record.properties);
  });
});
afterEach(() => forwarding[Symbol.dispose]());

const labelReads = vi.fn();

interface LabelRow {
  key: string;
  primaryCreatorType: string | null;
  creators: WorkLabelSource["creators"];
  fields: { title?: string; shortTitle?: string; date?: string };
}

const DOE = {
  itemID: 1,
  libraryID: 1,
  key: "DEE23456",
  indexedKey: "DEE23456",
};
const ROE = {
  itemID: 2,
  libraryID: 1,
  key: "REE34567",
  indexedKey: "REE34567",
};
const ROE_GROUP = {
  itemID: 3,
  libraryID: 4,
  key: "REE34567",
  indexedKey: "4_REE34567",
};
const PINE = {
  itemID: 4,
  libraryID: 4,
  key: "PINE2345",
  indexedKey: "PINE2345g4",
};
const LEE = {
  itemID: 5,
  libraryID: 1,
  key: "LEE56789",
  indexedKey: "LEE56789",
};
const KAY = {
  itemID: 6,
  libraryID: 1,
  key: "KAY23456",
  indexedKey: "KAY23456",
};
const RESOLUTIONS: Record<string, CitekeyResolution> = {
  doe2024: { kind: "unique", item: DOE },
  pine2023: { kind: "unique", item: PINE },
  roe2025: { kind: "ambiguous", candidates: [ROE, ROE_GROUP] },
  typo2024: { kind: "missing" },
  lee2019: { kind: "unique", item: LEE },
  kay2020: { kind: "unique", item: KAY },
};

const OCCURRENCES = new Map<string, readonly CitationOccurrence[]>([
  [
    "Draft.md",
    [
      occurrence("doe2024"),
      occurrence("pine2023"),
      occurrence("roe2025"),
      occurrence("typo2024"),
    ],
  ],
]);

const LINK_TARGETS: Record<string, string> = {
  "Doe 2024": "Literature/Doe 2024.md",
  "Roe 2025": "Literature/Roe 2025.md",
  "Literature/Lee 2019": "Literature/Lee 2019.md",
  Other: "Other.md",
};

const CACHES: Record<string, { frontmatter: Record<string, string> }> = {
  "Literature/Doe 2024.md": { frontmatter: { "zotero-key": "DEE23456" } },
  "Literature/Lee 2019.md": { frontmatter: { "zotero-key": "LEE56789" } },
  "Literature/Kay 2020.md": { frontmatter: { "zotero-key": "KAY23456" } },
};

const EXPECTED_RESOLVED = {
  "Draft.md": { "Other.md": 1, "Literature/Doe 2024.md": 1 },
};
const EXPECTED_UNRESOLVED = {
  "Draft.md": {
    [citedWorkNodeId("pine2023")]: 1,
    [citedWorkNodeId("roe2025")]: 1,
    [citedWorkNodeId("typo2024")]: 1,
  },
};

function rightClick(
  engine: FakeEngine,
  id: string,
  type = "unresolved",
): Menu | null {
  Menu.instances.length = 0;
  engine.renderer.onNodeRightClick(new MouseEvent("contextmenu"), id, type);
  return Menu.instances[0] ?? null;
}

function occurrence(
  raw: string,
  kind: CitationOccurrence["kind"] = "citekey",
): CitationOccurrence {
  return {
    kind,
    raw,
    position: {
      start: { line: 0, col: 0, offset: 0 },
      end: { line: 0, col: 0, offset: 0 },
    },
  };
}

interface RenderRecord {
  facaded: boolean;
  resolved: Record<string, Record<string, number>>;
  unresolved: Record<string, Record<string, number>>;
}

const CACHED_FILES = ["Draft.md", "Other.md", "Literature/Doe 2024.md"];
const VAULT_LINKS: LinkMap = { "Draft.md": { "Other.md": 1 } };

class FakeEngine {
  readonly renders: RenderRecord[] = [];
  rendered = Promise.withResolvers<void>();
  readonly cachedFiles: string[][] = [];
  readonly renderer: FakeRenderer;
  readonly filterOptions = new FakeControlSection();
  readonly colorGroupOptions = new FakeColorGroupSection();
  readonly displayOptions = new FakeControlSection();
  readonly onOptionsChange = vi.fn();
  options: GraphOptions = {};
  app: App;
  throwNext = false;
  hoverPopover: HoverPopover | null = null;
  nodes: () => GraphData["nodes"] = () => ({});
  handedOff: GraphData["nodes"] = {};

  constructor(app: App, realApp: App) {
    this.app = app;
    this.renderer = new FakeRenderer();
    this.renderer.onNodeClick = this.onNodeClick.bind(this);
    this.renderer.onNodeRightClick = this.onNodeRightClick.bind(this);
    this.renderer.onNodeHover = this.onNodeHover.bind(this);
    this.renderer.onNodeUnhover = this.onNodeUnhover.bind(this);
    this.colorGroupOptions.setColorQueries([]);
    this.#realApp = realApp;
  }

  readonly #realApp: App;

  getOptions(): GraphOptions {
    return {
      ...this.filterOptions.getOptions(),
      ...this.displayOptions.getOptions(),
    };
  }

  setOptions(options: GraphOptions): void {
    this.filterOptions.setOptions(options);
    this.displayOptions.setOptions(options);
    const colorGroups = options.colorGroups;
    if (isColorGroups(colorGroups)) {
      this.colorGroupOptions.setColorQueries(colorGroups);
      this.onOptionsChange();
    }
    this.render();
  }

  render(): number {
    this.rendered.resolve();
    this.rendered = Promise.withResolvers<void>();
    const { metadataCache } = this.app;
    this.renders.push({
      facaded: this.app !== this.#realApp,
      resolved: metadataCache.resolvedLinks,
      unresolved: metadataCache.unresolvedLinks,
    });
    this.cachedFiles.push(metadataCache.getCachedFiles!());
    if (this.throwNext) {
      this.throwNext = false;
      throw new Error("render failed");
    }
    const data: GraphData = { nodes: this.nodes() };
    this.renderer.setData(data);
    this.handedOff = data.nodes;
    return 0;
  }

  readonly nativeClicks: [string, string][] = [];

  onNodeClick(_evt: MouseEvent, id: string, type: string): void {
    this.nativeClicks.push([id, type]);
  }

  readonly nativeRightClicks: [string, string][] = [];

  onNodeRightClick(_evt: MouseEvent, id: string, type: string): void {
    this.nativeRightClicks.push([id, type]);
  }

  readonly nativeHovers: [string, string][] = [];
  nativeUnhovers = 0;

  onNodeHover(_evt: MouseEvent, id: string, type: string): void {
    this.nativeHovers.push([id, type]);
  }

  onNodeUnhover(): void {
    this.nativeUnhovers += 1;
  }
}

const NODE_POSITIONS: Record<string, { x: number; y: number }> = {
  [citedWorkNodeId("typo2024")]: { x: 10, y: 20 },
  "Literature/Doe 2024.md": { x: -5, y: 5 },
  "Literature/Lee 2019.md": { x: 0, y: 0 },
  "Literature/Kay 2020.md": { x: 1, y: 1 },
};

class FakeWindowTimers {
  readonly devicePixelRatio = window.devicePixelRatio;
  #now = 0;
  #nextId = 1;
  readonly #intervals = new Map<
    number,
    { callback: () => void; every: number; due: number }
  >();

  setInterval(callback: () => void, every: number): number {
    const id = this.#nextId++;
    this.#intervals.set(id, { callback, every, due: this.#now + every });
    return id;
  }

  clearInterval(id: number | undefined): void {
    if (id !== undefined) this.#intervals.delete(id);
  }

  advance(millis: number): void {
    const end = this.#now + millis;
    for (;;) {
      const next = [...this.#intervals.values()].sort(
        (left, right) => left.due - right.due,
      )[0];
      if (!next || next.due > end) break;
      this.#now = next.due;
      next.due += next.every;
      next.callback();
    }
    this.#now = end;
  }
}

function containerOn(timers: FakeWindowTimers): HTMLElement {
  const containerEl = document.createElement("div");
  Object.defineProperty(containerEl, "win", {
    configurable: true,
    value: timers,
  });
  return containerEl;
}

const rendererChanged = changeSignal();

class FakeRenderer {
  onNodeClick!: (evt: MouseEvent, id: string, type: string) => void;
  onNodeRightClick!: (evt: MouseEvent, id: string, type: string) => void;
  onNodeHover!: (evt: MouseEvent, id: string, type: string) => void;
  onNodeUnhover!: () => void;
  readonly timers = new FakeWindowTimers();
  containerEl = containerOn(this.timers);
  nodeLookup: Record<string, { x: number; y: number } | undefined> = {
    ...NODE_POSITIONS,
  };
  scale = 2;
  fTextShowMult: number | undefined = 0;
  panX = 4;
  panY = 6;
  nodes: FakeLabelNode[] = [];
  setData = vi.fn((data: GraphData) => {
    this.nodes = Object.keys(data.nodes).map(
      (id) =>
        this.nodes.find((node) => node.id === id) ?? new FakeLabelNode(id),
    );
  });
  links: FakeLink[] = [];
  highlightNode: GraphDrawnNode | null = null;
  pending = false;
  readonly #nodes = new Map<string, GraphDrawnNode>();

  getHighlightNode(): GraphDrawnNode | null {
    return this.highlightNode;
  }

  changed(): void {
    this.pending = true;
    rendererChanged.notify();
  }

  drawEdges(pairs: readonly (readonly [string, string])[], built = true): void {
    this.links = pairs.map(
      ([source, target]) => new FakeLink(this.node(source), this.node(target)),
    );
    if (built) for (const link of this.links) link.initGraphics();
  }

  node(id: string): GraphDrawnNode {
    const held = this.#nodes.get(id) ?? { id };
    this.#nodes.set(id, held);
    return held;
  }
}

class FakeSprite implements GraphLinkSprite {
  #tint = 0;

  get tint(): number {
    return this.#tint;
  }

  set tint(next: number) {
    this.#tint = next;
  }
}

class FakeLink {
  readonly sprite: GraphLinkSprite = new FakeSprite();
  line: GraphLinkSprite | null = null;

  readonly source: GraphDrawnNode;
  readonly target: GraphDrawnNode;

  constructor(source: GraphDrawnNode, target: GraphDrawnNode) {
    this.source = source;
    this.target = target;
  }

  initGraphics(): void {
    this.line = this.sprite;
  }

  clearGraphics(): void {
    this.line = null;
  }
}

const NATIVE_LINE = 0x999999;
const NATIVE_HIGHLIGHT = 0xffffff;
const CITATION_LINK = 0x0000ff;

function paint(renderer: FakeRenderer): Record<string, number> {
  if (renderer.pending) {
    renderer.pending = false;
    for (const link of renderer.links) {
      const highlight = renderer.getHighlightNode();
      const incident = highlight === link.source || highlight === link.target;
      if (link.line) link.line.tint = incident ? NATIVE_HIGHLIGHT : NATIVE_LINE;
    }
  }
  return Object.fromEntries(
    renderer.links.map((link) => [
      `${link.source.id} -> ${link.target.id}`,
      link.sprite.tint,
    ]),
  );
}

function fakeLeaf(
  viewType: "graph" | "localgraph",
  app: App,
  realApp: App,
): {
  leaf: WorkspaceLeaf;
  engine: FakeEngine;
  load: () => void;
  close: () => void;
  registered: readonly (() => unknown)[];
} {
  const engine = new FakeEngine(app, realApp);
  const registered: (() => unknown)[] = [];
  const shared = {
    app: realApp,
    getViewType: () => viewType,
    renderer: engine.renderer,
    register: (cb: () => unknown) => registered.push(cb),
    getState: () => ({}),
    setState: async (_state: unknown, _result: unknown) => {},
    onOptionsChange: () => {},
    onload: () => {},
  };
  const view = stubService<
    import("obsidian").View & {
      dataEngine?: FakeEngine;
      engine?: FakeEngine;
    }
  >(
    "View",
    viewType === "graph"
      ? { ...shared, dataEngine: engine }
      : {
          ...shared,
          engine,
          getState: () => ({ options: engine.getOptions() }),
        },
  );
  type MutableLeaf = {
    -readonly [K in keyof WorkspaceLeaf]: WorkspaceLeaf[K];
  } & { isDeferred: boolean };
  const leaf = stubService<MutableLeaf>("WorkspaceLeaf", {
    view,
    isDeferred: false,
  });
  return {
    leaf,
    engine,
    load: () => {
      leaf.view = view;
      leaf.isDeferred = false;
    },
    close: () => {
      for (const cb of registered.splice(0)) cb();
    },
    registered,
  };
}

const INDEX_EVENTS = new Set<string>([
  "changed",
  "membership-changed",
  "cited-by-invalidated",
]);

class CitationIndexStub {
  readonly #events = testEvent<CitationIndexEvent>();
  readonly events = this.#events.stream;
  wikilinks = new Map<string, readonly CitationOccurrence[]>();
  citationsByPath = vi.fn((syntaxes: readonly string[]) => {
    if (!syntaxes.includes("wikilink")) return OCCURRENCES;
    const byPath = new Map(OCCURRENCES);
    for (const [path, occurrences] of this.wikilinks) {
      byPath.set(path, [...(byPath.get(path) ?? []), ...occurrences]);
    }
    return byPath;
  });
  cold = false;
  readonly lookupRequests: string[][] = [];
  #revision = 0;
  readonly lookup = new CitationLookupStub(({ citekeys = [] }) => {
    this.lookupRequests.push([...citekeys]);
    return this.#answer(citekeys);
  });

  emit(event: string): void {
    if (event === "resolution-changed") {
      this.#revision += 1;
      this.lookup.refresh();
    }
    if (event === "changed")
      this.#events.emit({ type: "changed", path: "Draft.md" });
    else if (INDEX_EVENTS.has(event))
      this.#events.emit({
        type: event as "membership-changed" | "cited-by-invalidated",
      });
  }

  get lookupCount(): number {
    return this.lookup.activeObservations;
  }

  #answer(citekeys: readonly string[]): CitationLookupAnswer | null {
    if (this.cold) return null;
    return lookupAnswerFor(citekeys, RESOLUTIONS, `test-${this.#revision}`);
  }
}

interface FixtureOptions {
  graph?: Layer.Layer<GraphBuilt>;
  presentation?: boolean;
  popover?: boolean;
  labelDatabase?: boolean;
  labelLibraryScope?: number[];
  graphEnabled?: boolean;
  savedGlobal?: GraphOptions;
  wikilinkCitations?: boolean;
  links?: LinkMap;
  unresolved?: LinkMap;
  cachedFiles?: string[];
  notes?: Record<string, string>;
  savedLayout?: unknown;
  workspaceFileError?: Error;
  settings?: Partial<Settings>;
  observeGate?: Effect.Effect<void>;
}

const SETTLE = "150 millis";

const makeFixture = Effect.fnUntraced(function* (options: FixtureOptions = {}) {
  const listeners = new Map<string, Set<(...data: unknown[]) => unknown>>();
  const leaves: WorkspaceLeaf[] = [];
  const closers = new Map<WorkspaceLeaf, () => void>();
  const registrations = new Map<WorkspaceLeaf, readonly (() => unknown)[]>();
  let layoutReady: (() => void) | undefined;
  let layoutDone = false;
  const trigger = vi.fn();
  const workspace = stubService<App["workspace"]>("Workspace", {
    onLayoutReady(cb: () => void) {
      if (layoutDone) cb();
      else layoutReady = cb;
    },
    on: ((name: string, cb: (...data: unknown[]) => unknown): EventRef => {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name)!.add(cb);
      return stubService<EventRef>("EventRef", { e: workspace, name, cb });
    }) as App["workspace"]["on"],
    offref(ref: EventRef) {
      const { name, cb } = ref as {
        name: string;
        cb: (...data: unknown[]) => unknown;
      };
      listeners.get(name)?.delete(cb);
    },
    getLeavesOfType: (type: string) =>
      leaves.filter((leaf) => leaf.view.getViewType() === type),
    readWorkspaceFile: () =>
      options.workspaceFileError
        ? Promise.reject(options.workspaceFileError)
        : Promise.resolve(options.savedLayout ?? {}),
    trigger,
    requestSaveLayout: debounce(() => Promise.resolve()),
  });
  const metadataListeners = new Set<EventRef>();
  const graphPlugin = { options: options.savedGlobal ?? {} };
  const app = stubService<App>("App", {
    workspace,
    viewRegistry: stubService<NonNullable<App["viewRegistry"]>>(
      "ViewRegistry",
      {
        getViewCreatorByType: (type: "graph" | "localgraph") => () => {
          const made = fakeLeaf(type, app, app);
          Object.assign(made.leaf.view, {
            onload: () => made.engine.setOptions(graphPlugin.options),
          });
          return made.leaf.view;
        },
      },
    ),
    metadataCache: stubService<App["metadataCache"]>("MetadataCache", {
      resolvedLinks: options.links ?? VAULT_LINKS,
      unresolvedLinks: options.unresolved ?? {},
      getCachedFiles: () => [...(options.cachedFiles ?? CACHED_FILES)],
      getFirstLinkpathDest: (linkpath: string, _sourcePath: string) => {
        const path = LINK_TARGETS[linkpath];
        if (!path) return null;
        const file = new TFile();
        file.path = path;
        return file;
      },
      getCache: (path: string) => CACHES[path] ?? null,
      getFileCache: ({ path }: { path: string }) => CACHES[path] ?? null,
      on: (name: string) => {
        const ref = stubService<EventRef>("EventRef", { name });
        metadataListeners.add(ref);
        return ref;
      },
      offref: (ref: EventRef) => {
        metadataListeners.delete(ref);
      },
    }),
  });
  const citationIndex = new CitationIndexStub();
  const notes = createNoteHost(
    Object.fromEntries(
      Object.entries(
        options.notes ?? { "Literature/Doe 2024.md": "DEE23456" },
      ).map(([path, itemKey]) => [path, cache({ itemKey })]),
    ),
    { enabledAtRuntime: true },
  );
  const settings = settingsFeed({
    "citation.wikilink-citations": options.wikilinkCitations ?? false,
    ...options.settings,
  });
  const openCitekey = vi.fn(
    (_citekey: string, _pane: NavigationPane): Effect.Effect<void> =>
      Effect.void,
  );
  const openIndexedKey = vi.fn(
    (_indexedKey: string, _pane: NavigationPane): Effect.Effect<void> =>
      Effect.void,
  );
  const showInLibrary = vi.fn(
    (_indexedKey: string): Effect.Effect<void> => Effect.void,
  );
  const citationPopover = stubService<
    CitationPopoverShape & {
      showWork: Mock<CitationPopoverShape["showWork"]>;
    }
  >("CitationPopover", {
    showWork: vi.fn<CitationPopoverShape["showWork"]>(() => Effect.void),
    hide: vi.fn(() => Effect.void),
  });
  const readsEvents = testEvent<ZoteroReadsEvent>();
  const labelSource = (row: LabelRow): [string, WorkLabelSource] => [
    row.key,
    {
      libraryID: 1,
      creators: row.creators,
      primaryCreatorType: row.primaryCreatorType,
      title: row.fields.title ?? null,
      shortTitle: row.fields.shortTitle ?? null,
      date: row.fields.date ?? null,
    },
  ];
  const labelRows = (keys: readonly string[]) =>
    Effect.suspend(() => {
      const rows = labelReads([...keys]) as LabelRow[] | Promise<LabelRow[]>;
      return rows instanceof Promise
        ? Effect.promise(() => rows)
        : Effect.succeed(rows);
    }).pipe(Effect.map((rows) => new Map(rows.map(labelSource))));
  const reads = stubService<ZoteroReads["Service"]["reads"]>("ZoteroReadsApi", {
    WorkLabels: (({
      indexedKeys,
    }: {
      readonly indexedKeys: readonly string[];
    }) =>
      options.labelDatabase
        ? labelRows(indexedKeys)
        : Effect.fail(
            DbUnavailable.make({ message: "disconnected" }),
          )) as ZoteroReads["Service"]["reads"]["WorkLabels"],
  });
  const scopeResult = yield* Effect.scope;
  const scope = yield* Scope.fork(scopeResult);
  const context = yield* Layer.buildWithScope(
    layerGraphCitations.pipe(
      Layer.provideMerge(noteIndexOver(notes)),
      Layer.provide(
        Layer.mergeAll(
          layerWorkspaceFrom(workspace),
          layerMetadataCacheFrom(app.metadataCache),
          layerTestObsidianEnv({
            corePlugins: new Set(
              (options.graphEnabled ?? true) ? [GRAPH_CORE_PLUGIN_ID] : [],
            ),
          }),
          Layer.succeed(
            PluginHost,
            makePluginHost(
              stubService<Plugin & CliHost & RunningVersion>("Plugin", {
                app,
                version: "2.0.0",
              }),
            ),
          ),
          Layer.mock(ZoteroReads, { reads, events: readsEvents.stream }),
          Layer.mock(LibraryScope, {
            current: Effect.succeed({
              mode: "all" as const,
              invalid: false,
              available: (options.labelLibraryScope ?? [1]).map(
                (libraryID) => ({
                  libraryID,
                  name: "Library",
                  selector: { type: "personal" as const },
                }),
              ),
              unavailable: [],
            }),
          }),
          Layer.mock(CitationIndex, {
            events: citationIndex.events,
            changes: Stream.empty,
            citationsByPath: (syntaxes) =>
              Effect.sync(() => citationIndex.citationsByPath(syntaxes)),
          }),
          Layer.mock(CitationLookup, {
            observe: (changed) =>
              (options.observeGate ?? Effect.void).pipe(
                Effect.andThen(citationIndex.lookup.observe(changed)),
              ),
          }),
          Layer.mock(CitekeyEditor, { openCitekey, openIndexedKey }),
          Layer.mock(ShowInLibrary, { show: showInLibrary }),
          Layer.succeed(
            CitationPopover,
            (options.popover ?? true)
              ? Option.some(citationPopover)
              : Option.none(),
          ),
          settings.layer,
        ),
      ),
      Layer.provideMerge(options.graph ?? layerBuiltGraph),
    ),
    scope,
  );
  const service = Context.get(context, GraphCitations);
  const noteIndex = Context.get(context, NoteIndex);
  yield* noteIndex.whenIndexed;
  if (!options.graph) yield* Context.get(context, GraphBuilt).started;
  const engines: FakeEngine[] = [];
  const advance = (millis: number) =>
    Effect.gen(function* () {
      yield* TestClock.adjust(millis);
      for (const engine of engines) engine.renderer.timers.advance(millis);
    });
  const settleLookup = Effect.gen(function* () {
    if (!citationIndex.lookup.pending) return;
    const installed = engines.filter((engine) =>
      Object.hasOwn(engine, "render"),
    );
    for (const engine of installed) {
      engine.renders.length = 0;
      engine.cachedFiles.length = 0;
    }
    yield* Effect.promise(() => citationIndex.lookup.settle());
    yield* TestClock.adjust(SETTLE);
  });
  return {
    app,
    service,
    unload: Scope.close(scope, Exit.void),
    advance,
    settleLookup,
    citationIndex,
    citationLookup: citationIndex.lookup,
    writeNote: (path: string, itemKey: string | undefined) =>
      Effect.gen(function* () {
        const file = notes.vault.files.get(path) ?? notes.vault.addFile(path);
        notes.metadataCache.change(file, cache({ itemKey }));
        yield* noteIndex.whenSettled;
      }),
    settings,
    reads: {
      emit: (tag: "changed") => readsEvents.emit({ _tag: tag }),
    },
    openCitekey,
    openIndexedKey,
    showInLibrary,
    citationPopover,
    trigger,
    addLeaf(viewType: "graph" | "localgraph", id = `leaf-${leaves.length}`) {
      const made = fakeLeaf(viewType, app, app);
      engines.push(made.engine);
      if (options.presentation)
        Object.assign(made.engine.options, {
          "zotlit-color-citation-links": true,
          "zotlit-citation-popover": true,
        });
      Object.assign(made.leaf, { id });
      leaves.push(made.leaf);
      closers.set(made.leaf, made.close);
      registrations.set(made.leaf, made.registered);
      return made.engine;
    },
    viewCallbacks(id: string) {
      const leaf = leaves.find((candidate) => candidate.id === id)!;
      return registrations.get(leaf)!;
    },
    leaf: (id: string) => leaves.find((candidate) => candidate.id === id)!,
    closeLeaf(id: string) {
      const leaf = leaves.find((candidate) => candidate.id === id)!;
      leaves.splice(leaves.indexOf(leaf), 1);
      closers.get(leaf)!();
    },
    addDeferredLeaf(viewType: "graph" | "localgraph", saved?: GraphOptions) {
      const made = fakeLeaf(viewType, app, app);
      engines.push(made.engine);
      if (options.presentation)
        Object.assign(made.engine.options, {
          "zotlit-color-citation-links": true,
          "zotlit-citation-popover": true,
        });
      Object.assign(made.leaf, {
        id: `leaf-${leaves.length}`,
        view: {
          getViewType: () => viewType,
          getState: () => (saved ? { options: saved } : {}),
        },
        isDeferred: true,
      });
      leaves.push(made.leaf);
      return { engine: made.engine, load: made.load };
    },
    leafState(id: string) {
      const leaf = leaves.find((candidate) => candidate.id === id);
      return leaf!.view.getState();
    },
    layoutReady: Effect.gen(function* () {
      layoutDone = true;
      layoutReady?.();
      yield* settleLookup;
    }),
    fire: (name: string) => {
      for (const cb of listeners.get(name) ?? []) cb();
    },
    listenerCount: () =>
      [...listeners.values()].reduce((sum, set) => sum + set.size, 0),
  };
});

function makePresentationFixture(options: FixtureOptions = {}) {
  return makeFixture({ ...options, presentation: true });
}

afterEach(() => {
  warn.mockClear();
  themeStatesNothing();
});

describe("GraphCitations installation", () => {
  it.effect(
    "installs into an open graph after the plugin has started, not while the graph builds",
    () =>
      Effect.gen(function* () {
        const graph = makeGraphBuilt();
        const fixture = yield* makeFixture({ graph: graph.layer });
        const global = fixture.addLeaf("graph");
        yield* fixture.layoutReady;
        expect(Object.hasOwn(global, "render")).toBe(false);
        graph.settle();
        yield* TestClock.withLive(Effect.sleep("10 millis"));
        yield* fixture.settleLookup;
        expect(Object.hasOwn(global, "render")).toBe(true);
      }),
  );

  it.effect(
    "restores the render of a leaf whose first install the unload interrupts",
    () =>
      Effect.gen(function* () {
        const entered = yield* Deferred.make<void>();
        const fixture = yield* makeFixture({
          observeGate: Deferred.succeed(entered, undefined).pipe(
            Effect.andThen(Effect.never),
          ),
        });
        const engine = fixture.addLeaf("graph");
        const nativeRender: unknown = Reflect.get(engine, "render");
        yield* fixture.layoutReady;
        yield* Deferred.await(entered);

        yield* fixture.unload;

        expect(Reflect.get(engine, "render")).toBe(nativeRender);
      }),
  );

  it.effect(
    "uses Display defaults omitted from an older global graph bookmark",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture();
        const graph = fixture.addLeaf("graph", "bookmark");
        yield* fixture.layoutReady;
        graph.setOptions({
          "zotlit-author-title-labels": true,
          "zotlit-color-citation-links": true,
          "zotlit-citation-popover": true,
        });

        yield* Effect.promise(() =>
          fixture
            .leaf("bookmark")
            .view.setState(
              { options: { showArrow: true } },
              { history: false },
            ),
        );

        expect(graph.getOptions()).toMatchObject({
          "zotlit-author-title-labels": false,
          "zotlit-color-citation-links": false,
          "zotlit-citation-popover": false,
        });
      }),
  );

  it.effect(
    "uses Filter defaults omitted from an older global graph bookmark",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture({ wikilinkCitations: true });
        const graph = fixture.addLeaf("graph", "bookmark");
        yield* fixture.layoutReady;
        graph.setOptions({
          "zotlit-pandoc-citations": false,
          "zotlit-wikilink-citations": false,
          "zotlit-citation-connected-only": true,
        });

        yield* Effect.promise(() =>
          fixture
            .leaf("bookmark")
            .view.setState(
              { options: { showArrow: true } },
              { history: false },
            ),
        );

        expect(graph.getOptions()).toMatchObject({
          "zotlit-pandoc-citations": true,
          "zotlit-wikilink-citations": true,
          "zotlit-citation-connected-only": false,
        });
      }),
  );

  it.effect(
    "restores both saved Work Labels values from global graph bookmarks",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture();
        const graph = fixture.addLeaf("graph", "bookmark");
        yield* fixture.layoutReady;
        graph.setOptions({ "zotlit-author-title-labels": false });

        for (const enabled of [true, false]) {
          yield* Effect.promise(() =>
            fixture
              .leaf("bookmark")
              .view.setState(
                { options: { "zotlit-author-title-labels": enabled } },
                { history: false },
              ),
          );
          expect(graph.getOptions()["zotlit-author-title-labels"]).toBe(
            enabled,
          );
        }
      }),
  );

  it.effect(
    "installs once per renderer across repeated layout events and draws the additions",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture();
        const global = fixture.addLeaf("graph");
        const local = fixture.addLeaf("localgraph");

        yield* fixture.layoutReady;
        fixture.fire("layout-change");
        fixture.fire("active-leaf-change");

        for (const engine of [global, local]) {
          expect(engine.renders).toEqual([
            {
              facaded: true,
              resolved: EXPECTED_RESOLVED,
              unresolved: EXPECTED_UNRESOLVED,
            },
          ]);
          expect(engine.app).toBe(fixture.app);
        }
        global.renderer.onNodeClick(new MouseEvent("click"), "Other.md", "");
        expect(global.nativeClicks).toEqual([["Other.md", ""]]);
        expect(fixture.citationIndex.citationsByPath).toHaveBeenCalledWith([
          "citekey",
        ]);
      }),
  );

  it.effect("restores the real app when the native render throws", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      const engine = fixture.addLeaf("graph");
      yield* fixture.layoutReady;

      engine.throwNext = true;
      fixture.citationIndex.emit("backfilled");
      fixture.citationIndex.emit("changed");
      yield* fixture.advance(150);

      expect(engine.app).toBe(fixture.app);
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        "Graph render failed",
        expect.objectContaining({ viewType: "graph" }),
      );
    }),
  );
});

describe("GraphCitations clicks", () => {
  it.effect(
    "opens a Cited Work Node through the citekey action and never natively",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makePresentationFixture();
        const engine = fixture.addLeaf("graph");
        yield* fixture.layoutReady;

        engine.renderer.onNodeClick(
          new MouseEvent("click"),
          citedWorkNodeId("typo2024"),
          "unresolved",
        );

        expect(fixture.openCitekey).toHaveBeenCalledExactlyOnceWith(
          "typo2024",
          false,
        );
        expect(engine.nativeClicks).toEqual([]);
      }),
  );
});

describe("GraphCitations node identity", () => {
  it.effect(
    "keeps native actions and color on an unresolved Wikilink that shares a work's label",
    () =>
      Effect.gen(function* () {
        const nativeId = "@doe2024";
        const workId = citedWorkNodeId("doe2024");
        themeStates("rgb(120, 82, 238)", "rgb(136, 136, 136)");
        const fixture = yield* makePresentationFixture({
          notes: {},
          cachedFiles: ["Draft.md", "Todo.md"],
          links: {},
          unresolved: { "Todo.md": { [nativeId]: 1 } },
        });
        fixture.citationIndex.citationsByPath.mockReturnValue(
          new Map([["Draft.md", [occurrence("doe2024")]]]),
        );
        const engine = fixture.addLeaf("graph");
        engine.nodes = () => ({
          [nativeId]: graphNode("unresolved"),
          [workId]: graphNode("unresolved"),
        });
        const { renderer } = engine;
        renderer.nodeLookup[nativeId] = { x: 1, y: 2 };
        renderer.nodeLookup[workId] = { x: 2, y: 3 };
        yield* fixture.layoutReady;

        renderer.onNodeHover(
          new MouseEvent("mouseover"),
          nativeId,
          "unresolved",
        );
        renderer.onNodeClick(new MouseEvent("click"), nativeId, "unresolved");
        const nativeMenu = rightClick(engine, nativeId);

        expect({
          hovers: engine.nativeHovers,
          clicks: engine.nativeClicks,
          rightClicks: engine.nativeRightClicks,
          openedWork: fixture.openCitekey.mock.calls.length,
          showedWork: fixture.citationPopover.showWork.mock.calls.length,
          hasCitedWorkMenu: nativeMenu !== null,
          color: engine.handedOff[nativeId]!.color,
        }).toEqual({
          hovers: [[nativeId, "unresolved"]],
          clicks: [[nativeId, "unresolved"]],
          rightClicks: [[nativeId, "unresolved"]],
          openedWork: 0,
          showedWork: 0,
          hasCitedWorkMenu: false,
          color: undefined,
        });

        renderer.onNodeHover(new MouseEvent("mouseover"), workId, "unresolved");
        renderer.onNodeClick(new MouseEvent("click"), workId, "unresolved");
        const workMenu = rightClick(engine, workId);

        expect(
          fixture.citationPopover.showWork,
        ).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            work: { kind: "citekey", citekey: "doe2024" },
          }),
        );
        expect(fixture.openCitekey).toHaveBeenCalledExactlyOnceWith(
          "doe2024",
          false,
        );
        expect(workMenu?.items).toHaveLength(4);
        expect(engine.handedOff[workId]!.color).toEqual({
          a: 1,
          rgb: 0x888888,
        });
      }),
  );
});

describe("GraphCitations right-clicks", () => {
  it.effect(
    "offers every action for a Cited Work Node whose key names one item",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture();
        const engine = fixture.addLeaf("graph");
        yield* fixture.layoutReady;

        const menu = rightClick(engine, citedWorkNodeId("pine2023"));

        expect(menu?.items).toHaveLength(4);
        expect(engine.nativeRightClicks).toEqual([]);
        expect(fixture.trigger).toHaveBeenCalledWith(
          "zotlit:graph-cited-work-menu",
          menu,
          expect.objectContaining({ citekey: "pine2023" }),
        );

        const opened = vi.spyOn(window, "open").mockReturnValue(null);
        const copied = vi
          .spyOn(navigator.clipboard, "writeText")
          .mockResolvedValue();
        for (const item of menu!.items) item.click();

        expect(fixture.openCitekey).toHaveBeenCalledExactlyOnceWith(
          "pine2023",
          false,
        );
        expect(opened).toHaveBeenCalledExactlyOnceWith(
          "zotero://select/groups/4/items/PINE2345",
        );
        expect(fixture.showInLibrary).toHaveBeenCalledExactlyOnceWith(
          "PINE2345g4",
        );
        expect(copied).toHaveBeenCalledExactlyOnceWith("pine2023");
      }),
  );
});

describe("GraphCitations hovers", () => {
  it.effect(
    "shows the Citation Popover of a Cited Work Node, anchored at the node",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makePresentationFixture();
        const engine = fixture.addLeaf("graph");
        yield* fixture.layoutReady;

        engine.renderer.onNodeHover(
          new MouseEvent("mouseover"),
          citedWorkNodeId("typo2024"),
          "unresolved",
        );

        expect(fixture.citationPopover.showWork).toHaveBeenCalledOnce();
        const request = fixture.citationPopover.showWork.mock.calls[0]![0];
        expect(request).toMatchObject({
          hoverParent: engine,
          work: { kind: "citekey", citekey: "typo2024" },
        });
        expect(request).not.toHaveProperty("sourcePath");
        const anchor = request.targetEl;
        expect(anchor.parentElement).toBe(engine.renderer.containerEl);
        expect(
          engine.renderer.containerEl.querySelector(
            "[data-graph-hover-anchor]",
          ),
        ).toBe(anchor);
        expect(engine.nativeHovers).toEqual([]);
      }),
  );

  it.effect(
    "leaves the hover to Obsidian and shows no popover row on a host with no Citation Popover",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makePresentationFixture({ popover: false });
        const engine = fixture.addLeaf("graph");
        yield* fixture.layoutReady;
        const nodeId = citedWorkNodeId("typo2024");

        engine.renderer.onNodeHover(
          new MouseEvent("mouseover"),
          nodeId,
          "unresolved",
        );

        expect(engine.nativeHovers).toEqual([[nodeId, "unresolved"]]);
        expect(
          Object.keys(engine.displayOptions.optionListeners).filter((key) =>
            key.startsWith("zotlit-"),
          ),
        ).toEqual([
          "zotlit-color-citation-links",
          "zotlit-author-title-labels",
        ]);
      }),
  );

  it.effect(
    "holds a Citation Popover only after it moves to the new node's anchor",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makePresentationFixture();
        const engine = fixture.addLeaf("graph");
        yield* fixture.layoutReady;
        engine.renderer.onNodeHover(
          new MouseEvent("mouseover"),
          citedWorkNodeId("typo2024"),
          "unresolved",
        );
        const first = fixture.citationPopover.showWork.mock.lastCall![0];
        const popover = fakePopover(first.targetEl);
        engine.hoverPopover = popover;
        engine.renderer.onNodeUnhover();
        popover.onTarget = false;

        engine.renderer.onNodeHover(
          new MouseEvent("mouseover"),
          "Literature/Doe 2024.md",
          "",
        );
        const next = fixture.citationPopover.showWork.mock.lastCall![0];
        expect(next.targetEl).not.toBe(first.targetEl);
        yield* fixture.advance(200);

        expect(popover.onTarget).toBe(false);
        expect(popover.transition).not.toHaveBeenCalled();

        popover.targetEl = next.targetEl;
        yield* fixture.advance(200);

        expect(popover.onTarget).toBe(true);
        expect(popover.transition).toHaveBeenCalledOnce();
      }),
  );

  it.effect("lets go of a hold when the hovered graph closes", () =>
    Effect.gen(function* () {
      const fixture = yield* makePresentationFixture();
      const engine = fixture.addLeaf("graph", "hovered");
      const other = fixture.addLeaf("localgraph", "remaining");
      const { containerEl } = engine.renderer;
      yield* fixture.layoutReady;
      engine.renderer.onNodeHover(
        new MouseEvent("mouseover"),
        citedWorkNodeId("typo2024"),
        "unresolved",
      );
      const popover = fakePopover(containerEl.children[0] as HTMLElement);
      engine.hoverPopover = popover;
      yield* fixture.advance(200);
      expect(popover.transition).toHaveBeenCalledOnce();

      fixture.closeLeaf("hovered");
      expect(fixture.citationIndex.lookupCount).toBe(1);
      expect(rowNames(other).length).toBeGreaterThan(0);

      popover.onTarget = false;
      yield* fixture.advance(600);
      expect(popover.onTarget).toBe(false);
      expect(popover.transition).toHaveBeenCalledOnce();
      expect(containerEl.children).toHaveLength(0);
      expect(rowNames(engine)).toEqual([]);
      fixture.closeLeaf("remaining");
      expect(fixture.citationIndex.lookupCount).toBe(0);
    }),
  );

  it.effect(
    "lets go of a hold on the window that armed it, after the graph moved to a pop-out",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makePresentationFixture();
        const engine = fixture.addLeaf("graph", "hovered");
        const { containerEl } = engine.renderer;
        yield* fixture.layoutReady;
        engine.renderer.onNodeHover(
          new MouseEvent("mouseover"),
          citedWorkNodeId("typo2024"),
          "unresolved",
        );
        const popover = fakePopover(containerEl.children[0] as HTMLElement);
        engine.hoverPopover = popover;
        yield* fixture.advance(200);
        expect(popover.transition).toHaveBeenCalledOnce();

        const popout = { clearInterval: vi.fn() };
        Object.defineProperty(containerEl, "win", {
          configurable: true,
          value: popout,
        });
        fixture.closeLeaf("hovered");

        popover.onTarget = false;
        yield* fixture.advance(600);
        expect(popover.onTarget).toBe(false);
        expect(popover.transition).toHaveBeenCalledOnce();
        expect(popout.clearInterval).not.toHaveBeenCalled();
      }),
  );
});

function fakePopover(targetEl: HTMLElement): HoverPopover & {
  onTarget: boolean;
  transition: Mock<(...args: unknown[]) => void>;
} {
  const transition: Mock<(...args: unknown[]) => void> = vi.fn(
    (..._args: unknown[]) => undefined,
  );
  return stubService<
    HoverPopover & {
      onTarget: boolean;
      transition: typeof transition;
    }
  >("HoverPopover", {
    state: PopoverState.Shown,
    onTarget: true,
    targetEl,
    transition,
    hide: vi.fn(),
  });
}

describe("GraphCitations re-rendering", () => {
  it.effect("requests only the citekeys in the current graph facts", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      fixture.addLeaf("graph");
      yield* fixture.layoutReady;

      expect(fixture.citationIndex.lookupRequests.at(-1)).toEqual([
        "doe2024",
        "pine2023",
        "roe2025",
        "typo2024",
      ]);
    }),
  );
});

describe("GraphCitations node colours", () => {
  const nodes = () => ({
    "Literature/Doe 2024.md": graphNode(""),
    [citedWorkNodeId("typo2024")]: graphNode("unresolved"),
    [citedWorkNodeId("roe2025")]: graphNode("unresolved"),
    "Draft.md": graphNode(""),
  });

  it.effect("colors only Cited Work Nodes without a group", () =>
    Effect.gen(function* () {
      themeStates("rgb(120, 82, 238)", "rgb(136, 136, 136)");
      const fixture = yield* makeFixture();
      const engine = fixture.addLeaf("graph");
      engine.nodes = nodes;

      yield* fixture.layoutReady;

      expect(colorsOf(engine.handedOff)).toEqual({
        "Literature/Doe 2024.md": undefined,
        [citedWorkNodeId("typo2024")]: { a: 1, rgb: 0x888888 },
        [citedWorkNodeId("roe2025")]: { a: 1, rgb: 0x888888 },
        "Draft.md": undefined,
      });
    }),
  );
});

function colorsOf(
  nodes: GraphData["nodes"],
): Record<string, GraphColor | null | undefined> {
  return Object.fromEntries(
    Object.entries(nodes).map(([id, node]) => [id, node.color]),
  );
}

describe("GraphCitations teardown", () => {
  it.effect(
    "keeps another plugin's render wrapper when ZotLit is disabled",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture();
        const engine = fixture.addLeaf("graph");
        yield* fixture.layoutReady;
        const otherPlugin = vi.fn();
        using patches = new DisposableStack();
        patches.defer(
          around(engine, {
            render: (native) =>
              function (this: FakeEngine) {
                otherPlugin();
                return native.call(this);
              },
          }),
        );

        fixture.settings.update({ "citation.graph-citations": false });
        engine.render();

        expect(otherPlugin).toHaveBeenCalledTimes(2);
        expect(engine.renders.at(-1)?.facaded).toBe(false);
      }),
  );

  it.effect(
    "restores every member, draws natively once, and unsubscribes on dispose",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture();
        const engine = fixture.addLeaf("graph");
        const nativeClick = engine.renderer.onNodeClick;
        const nativeRightClick = engine.renderer.onNodeRightClick;
        yield* fixture.layoutReady;

        yield* fixture.unload;

        expect(Object.hasOwn(engine, "render")).toBe(false);
        expect(engine.renderer.onNodeClick).toBe(nativeClick);
        expect(engine.renderer.onNodeRightClick).toBe(nativeRightClick);
        expect(engine.renders).toHaveLength(2);
        expect(engine.renders[1]!.facaded).toBe(false);
        expect(fixture.listenerCount()).toBe(0);
        fixture.citationIndex.emit("backfilled");
        yield* fixture.writeNote("Literature/Poe 2026.md", "PEE45678");
        expect(engine.renders).toHaveLength(2);
      }),
  );
});

function rowNames(
  engine: FakeEngine,
  section: FakeControlSection = engine.filterOptions,
): string[] {
  return settingsOf(section.childrenEl).map((row) => row.name);
}

function rowToggle(
  engine: FakeEngine,
  name: string,
  section: FakeControlSection = engine.filterOptions,
): ToggleComponent {
  const row = settingsOf(section.childrenEl).find(
    (candidate) => candidate.name === name,
  );
  return row!.components[0] as ToggleComponent;
}

describe("GraphCitations Filters rows", () => {
  it.effect(
    "takes each note's Wikilink Citations away while that row is off, and leaves every other link to a Literature Note alone",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture({
          wikilinkCitations: true,
          links: {
            "Draft.md": { "Other.md": 1 },
            "Reading.md": { "Literature/Doe 2024.md": 1 },
            "Alias.md": { "Literature/Doe 2024.md": 1 },
            "Heading.md": { "Literature/Doe 2024.md": 1 },
          },
        });
        fixture.citationIndex.wikilinks.set("Reading.md", [
          occurrence("Doe 2024", "wikilink"),
        ]);
        const engine = fixture.addLeaf("graph");
        yield* fixture.layoutReady;

        rowToggle(engine, m.graph_option_wikilink_citations_name()).toggle(
          false,
        );

        expect(engine.renders.at(-1)!.resolved).toEqual({
          "Draft.md": { "Other.md": 1, "Literature/Doe 2024.md": 1 },
          "Reading.md": {},
          "Alias.md": { "Literature/Doe 2024.md": 1 },
          "Heading.md": { "Literature/Doe 2024.md": 1 },
        });
        expect(fixture.citationIndex.citationsByPath).toHaveBeenCalledWith([
          "citekey",
          "wikilink",
        ]);
      }),
  );

  it.effect(
    "keeps a local graph's row in the leaf state Obsidian persists",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture();
        const engine = fixture.addLeaf("localgraph", "local-1");
        yield* fixture.layoutReady;

        rowToggle(engine, m.graph_option_citation_connected_only_name()).toggle(
          true,
        );

        expect(fixture.leafState("local-1")).toEqual({
          options: {
            "zotlit-pandoc-citations": true,
            "zotlit-citation-connected-only": true,
            "zotlit-color-citation-links": false,
            "zotlit-citation-popover": false,
            "zotlit-author-title-labels": false,
          },
        });
      }),
  );
});

function groupsButton(engine: FakeEngine): HTMLButtonElement {
  const buttons = [
    ...engine.colorGroupOptions.childrenEl.querySelectorAll("button"),
  ];
  return buttons.find(
    (button) =>
      button.textContent === m.graph_citations_add_literature_notes_group(),
  )!;
}

describe("GraphCitations Groups button", () => {
  it.effect(
    "adds one literature notes group, keeps the groups the user has, and saves",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture();
        const engine = fixture.addLeaf("graph");
        yield* fixture.layoutReady;
        const mine = { query: "tag:#paper", color: { a: 1, rgb: 0x00ff00 } };
        engine.colorGroupOptions.setColorQueries([mine]);

        groupsButton(engine).click();

        expect(engine.colorGroupOptions.getColoredQueries()).toEqual([
          mine,
          { query: '["zotero-key"]', color: DEFAULT_COLOR },
        ]);
        expect(engine.onOptionsChange).toHaveBeenCalledOnce();
      }),
  );
});

describe("GraphCitations citation edge colour", () => {
  const CITED_WORK_EDGE = `Draft.md -> ${citedWorkNodeId("typo2024")}`;
  const EDGES = [
    ["Draft.md", "Other.md"],
    ["Draft.md", "Literature/Doe 2024.md"],
    ["Draft.md", citedWorkNodeId("typo2024")],
  ] as const;

  const drawn = Effect.fnUntraced(function* (options: FixtureOptions = {}) {
    themeStates("rgb(120, 82, 238)", "rgb(136, 136, 136)", "rgb(0, 0, 255)");
    const fixture = yield* makePresentationFixture(options);
    const engine = fixture.addLeaf("graph");
    engine.renderer.drawEdges(EDGES);
    yield* fixture.layoutReady;
    return { fixture, engine };
  });

  it.effect(
    "draws the edges a citation named in its own colour and every other edge natively",
    () =>
      Effect.gen(function* () {
        const { engine } = yield* drawn();

        expect(paint(engine.renderer)).toEqual({
          "Draft.md -> Other.md": NATIVE_LINE,
          "Draft.md -> Literature/Doe 2024.md": CITATION_LINK,
          [CITED_WORK_EDGE]: CITATION_LINK,
        });
      }),
  );

  it.effect(
    "draws the one line a reciprocal pair shows in the citation colour",
    () =>
      Effect.gen(function* () {
        themeStates(
          "rgb(120, 82, 238)",
          "rgb(136, 136, 136)",
          "rgb(0, 0, 255)",
        );
        const fixture = yield* makePresentationFixture();
        const engine = fixture.addLeaf("graph");
        engine.renderer.drawEdges([
          ["Draft.md", "Literature/Doe 2024.md"],
          ["Literature/Doe 2024.md", "Draft.md"],
        ]);
        yield* fixture.layoutReady;

        expect(paint(engine.renderer)).toEqual({
          "Draft.md -> Literature/Doe 2024.md": CITATION_LINK,
          "Literature/Doe 2024.md -> Draft.md": CITATION_LINK,
        });
      }),
  );

  it.effect(
    "draws an ordinary edge natively while the citation the other way is out of the render",
    () =>
      Effect.gen(function* () {
        themeStates(
          "rgb(120, 82, 238)",
          "rgb(136, 136, 136)",
          "rgb(0, 0, 255)",
        );
        const fixture = yield* makePresentationFixture();
        const engine = fixture.addLeaf("localgraph");
        engine.renderer.drawEdges([["Literature/Doe 2024.md", "Draft.md"]]);
        yield* fixture.layoutReady;

        expect(paint(engine.renderer)).toEqual({
          "Literature/Doe 2024.md -> Draft.md": NATIVE_LINE,
        });
      }),
  );
});

function addNativeRows(
  engine: FakeEngine,
  viewType: "graph" | "localgraph",
): void {
  Object.assign(engine.options, {
    showTags: false,
    showAttachments: false,
    hideUnresolved: false,
    showOrphans: true,
    showArrow: false,
  });
  const rows: [FakeControlSection, string][] = [
    [engine.filterOptions, "showTags"],
    [engine.filterOptions, "showAttachments"],
    [engine.filterOptions, "hideUnresolved"],
    [engine.displayOptions, "showArrow"],
  ];
  if (viewType === "graph") rows.push([engine.filterOptions, "showOrphans"]);
  for (const [section, key] of rows) {
    section.optionListeners[key] = (value?: unknown) => {
      if (value !== undefined) engine.options[key] = value;
      return engine.options[key];
    };
  }
}

const presetFixture = Effect.fnUntraced(function* (
  options: FixtureOptions & { viewType?: "graph" | "localgraph" } = {},
) {
  const fixture = yield* makePresentationFixture(options);
  const viewType = options.viewType ?? "graph";
  const engine = fixture.addLeaf(viewType, "preset-leaf");
  addNativeRows(engine, viewType);
  return {
    ...fixture,
    engine,
    leaf: fixture.leaf("preset-leaf"),
    apply: () => fixture.service.applyPreset(fixture.leaf("preset-leaf")),
  };
});

const PRESET_ROWS = {
  "zotlit-author-title-labels": true,
  "zotlit-pandoc-citations": true,
  "zotlit-citation-connected-only": true,
  "zotlit-color-citation-links": true,
  "zotlit-citation-popover": true,
};

describe("GraphCitations Citation Graph preset", () => {
  it.effect(
    "presets the global graph, and adds the literature notes group",
    () =>
      Effect.gen(function* () {
        const fixture = yield* presetFixture();
        yield* fixture.layoutReady;

        yield* fixture.apply();

        expect(fixture.engine.options).toMatchObject({
          ...PRESET_ROWS,
          showTags: false,
          showAttachments: false,
          hideUnresolved: false,
          showOrphans: false,
          showArrow: true,
        });
        expect(fixture.engine.colorGroupOptions.getColoredQueries()).toEqual([
          { query: '["zotero-key"]', color: DEFAULT_COLOR },
        ]);
      }),
  );

  it.effect("preserves the user's forces when applying the preset", () =>
    Effect.gen(function* () {
      const fixture = yield* presetFixture();
      yield* fixture.layoutReady;
      fixture.engine.options.centerStrength = 0.42;
      fixture.engine.options.textFadeMultiplier = -0.5;

      yield* fixture.apply();

      expect(fixture.engine.options.centerStrength).toBe(0.42);
      expect(fixture.engine.options.textFadeMultiplier).toBe(-0.5);
    }),
  );
});

class FakeLabelContainer implements GraphTextContainer {
  updateTransform(): void {}
  x = 0;
  y = 0;
  alpha = 1;
  visible = true;
  zIndex = 2;
  eventMode = "none";
  parent: GraphTextContainer | null = null;
  children: GraphTextDisplay[] = [];
  destroyed = false;
  scale = {
    x: 1,
    y: 1,
    set(x: number, y = x) {
      this.x = x;
      this.y = y;
    },
  };
  addChild(child: GraphTextDisplay): void {
    this.children.push(child);
    child.parent = this;
  }
  removeChild(child: GraphTextDisplay): void {
    this.children = this.children.filter((held) => held !== child);
    child.parent = null;
  }
  destroy(options?: { children?: boolean }): void {
    if (options?.children) for (const child of this.children) child.destroy();
    this.children = [];
    this.parent?.removeChild(this);
    this.destroyed = true;
  }
}
class FakeLabelText extends FakeLabelContainer {
  anchor = {
    x: 0,
    y: 0,
    set(x: number, y: number) {
      this.x = x;
      this.y = y;
    },
  };
  resolution = 1;
  public text: string;
  public style: GraphTextStyle;

  constructor(text: string, style: GraphTextStyle) {
    super();
    this.text = text;
    this.style = style;
  }
  get width(): number {
    return Array.from(this.text).reduce(
      (sum, character) => sum + (character.codePointAt(0)! > 255 ? 20 : 10),
      0,
    );
  }
  get height(): number {
    return this.style.fontSize;
  }
}
class FakeLabelNode implements GraphDrawnNode {
  text: GraphTextDisplay | null = null;
  hanger = new FakeLabelContainer();
  public id: string;

  constructor(id: string) {
    this.id = id;
  }
  getTextStyle(): GraphTextStyle {
    return {
      fontFamily: "Arial",
      fontSize: 16,
      fill: 0x112233,
      wordWrap: true,
    };
  }
  initGraphics(): boolean {
    if (this.text) return false;
    this.text = new FakeLabelText(this.id, this.getTextStyle());
    this.hanger.addChild(this.text);
    return true;
  }
  clearGraphics(): void {
    this.text?.destroy();
    this.text = null;
  }
}

function labelLines(node: FakeLabelNode): FakeLabelText[] {
  return (node.text as FakeLabelContainer).children as FakeLabelText[];
}
function installFakeLabelPixi(): Disposable {
  using cleanup = new DisposableStack();
  cleanup.defer(() => {
    vi.unstubAllGlobals();
    labelReads.mockReset();
  });
  vi.stubGlobal("PIXI", { Container: FakeLabelContainer, Text: FakeLabelText });
  labelReads.mockImplementation((keys: string[]) =>
    keys.map((key) => ({
      key,
      primaryCreatorType: "author",
      creators: [{ creatorType: "author", lastName: "Doe", firstName: "Jane" }],
      fields: {
        itemType: "book",
        title: "A study of graphs",
        shortTitle: "Graph study",
        date: "2024",
      },
    })),
  );
  return cleanup.move();
}

describe("Graph Work Labels", () => {
  it.effect(
    "fills only drawn works outside render and covers lazy rebuild, width, refresh, and native restoration",
    () =>
      Effect.gen(function* () {
        using _pixi = installFakeLabelPixi();
        const fixture = yield* makePresentationFixture({ labelDatabase: true });
        const engine = fixture.addLeaf("graph");
        engine.nodes = () => ({
          "Literature/Doe 2024.md": graphNode(""),
          [citedWorkNodeId("pine2023")]: graphNode("unresolved"),
          [citedWorkNodeId("roe2025")]: graphNode("unresolved"),
          [citedWorkNodeId("typo2024")]: graphNode("unresolved"),
          "Other.md": graphNode(""),
        });
        yield* fixture.layoutReady;
        engine.setOptions({ "zotlit-author-title-labels": true });
        expect(labelReads).not.toHaveBeenCalled();
        yield* fixture.advance(150);
        expect(labelReads.mock.calls.map(([keys]): unknown => keys)).toEqual([
          ["DEE23456", "PINE2345g4"],
        ]);
        const doe = engine.renderer.nodes.find(
          (node) => node.id === "Literature/Doe 2024.md",
        )!;
        const pine = engine.renderer.nodes.find(
          (node) => node.id === citedWorkNodeId("pine2023"),
        )!;
        const init = Reflect.get(doe, "initGraphics");
        doe.initGraphics();
        pine.initGraphics();
        expect(labelLines(doe).map((line) => line.text)).toEqual([
          "Doe 2024",
          "Graph study",
        ]);
        expect(labelLines(pine).map((line) => line.text)).toEqual([
          "Doe 2024",
          "Graph study",
        ]);
        expect(doe.text).not.toBe(pine.text);
        expect(labelLines(doe)[1]!.alpha).toBe(0.6);
        const labelContainer = doe.text as FakeLabelContainer;
        const titleY = labelLines(doe)[1]!.y;
        engine.renderer.scale = 0.25;
        labelContainer.updateTransform();
        expect(labelLines(doe)[1]!.alpha).toBe(0);
        expect(labelLines(doe)[1]!.y).toBe(titleY);
        engine.renderer.highlightNode = doe;
        labelContainer.updateTransform();
        expect(labelLines(doe)[1]!.alpha).toBe(0.6);
        engine.renderer.highlightNode = null;
        engine.renderer.scale = 2;
        engine.renderer.fTextShowMult = 0.5;
        labelContainer.updateTransform();
        expect(labelLines(doe)[1]!.alpha).toBe(0.3);
        engine.renderer.fTextShowMult = undefined;
        labelContainer.updateTransform();
        expect(labelLines(doe)[1]!.alpha).toBe(0.6);
        expect(labelLines(doe)[0]!.anchor.y).toBe(0);
        engine.render();
        expect(doe).toHaveProperty("initGraphics", init);
        expect(labelReads).toHaveBeenCalledOnce();
        const oldLines = labelLines(doe);
        doe.clearGraphics();
        expect(oldLines.every((line) => line.destroyed)).toBe(true);
        doe.initGraphics();
        expect(labelLines(doe)[0]!.text).toBe("Doe 2024");
        for (const id of [
          citedWorkNodeId("roe2025"),
          citedWorkNodeId("typo2024"),
          "Other.md",
        ]) {
          const node = engine.renderer.nodes.find(
            (candidate) => candidate.id === id,
          )!;
          node.initGraphics();
          expect(node.text).toBeInstanceOf(FakeLabelText);
        }
        labelReads.mockImplementation((keys: string[]) =>
          keys.map((key) => ({
            key,
            primaryCreatorType: "author",
            creators: [
              { creatorType: "author", lastName: "Lee", firstName: "" },
            ],
            fields: {
              itemType: "book",
              shortTitle: "文献关系图谱研究文献关系图谱研究文献关系图谱研究",
              date: "2025",
            },
          })),
        );
        fixture.citationIndex.emit("resolution-changed");
        yield* fixture.advance(150);
        expect(labelLines(doe)[0]!.text).toBe("Lee 2025");
        expect(labelLines(doe)[1]!.text).toBe("文献关系图谱研究文献关…");
        expect(labelLines(doe)[1]!.width).toBeLessThanOrEqual(240);
        const renders = engine.renders.length;
        engine.displayOptions.optionListeners["zotlit-author-title-labels"]!(
          false,
        );
        yield* fixture.advance(150);
        expect(engine.renders.length).toBe(renders + 1);
        expect(doe.text).toBeInstanceOf(FakeLabelText);
        expect(doe).toHaveProperty(
          "initGraphics",
          Reflect.get(FakeLabelNode.prototype, "initGraphics"),
        );
      }),
  );

  it.effect(
    "destroys owned sprites and restores native labels once per leaf on unload",
    () =>
      Effect.gen(function* () {
        using _pixi = installFakeLabelPixi();
        const fixture = yield* makePresentationFixture({ labelDatabase: true });
        const engines = [
          fixture.addLeaf("graph"),
          fixture.addLeaf("localgraph"),
        ];
        for (const engine of engines)
          engine.nodes = () => ({ "Literature/Doe 2024.md": graphNode("") });
        yield* fixture.layoutReady;
        for (const engine of engines)
          engine.setOptions({ "zotlit-author-title-labels": true });
        yield* fixture.advance(150);
        const snapshots = engines.map((engine) => {
          const node = engine.renderer.nodes[0]!;
          node.initGraphics();
          return {
            engine,
            node,
            lines: labelLines(node),
            renders: engine.renders.length,
          };
        });
        expect(labelReads).toHaveBeenCalledOnce();
        yield* fixture.unload;
        for (const { engine, node, lines, renders } of snapshots) {
          expect(node.text).toBeInstanceOf(FakeLabelText);
          expect(lines.every((line) => line.destroyed)).toBe(true);
          expect(engine.renders.length).toBe(renders + 1);
        }
      }),
  );
});
