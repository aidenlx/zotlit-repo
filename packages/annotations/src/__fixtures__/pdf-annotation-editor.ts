import type {
  DisplaySetting,
  PdfReader,
  ReaderTextSelection,
  SelectionActions,
  TextSelectionState,
  ReaderTool,
} from "@zotlit/reader-api";
import {
  DateTime,
  Effect,
  Exit,
  Fiber,
  PubSub,
  Scope as EffectScope,
  Stream,
} from "effect";
import type { Duration } from "effect";
import * as Atom from "effect/reactivity/Atom";
import { makeAtomRegistry } from "@zotlit/plugin-kernel/atom-registry.ts";
import type { HoverParent, Scope } from "obsidian";
import { vi } from "vitest";
import type { Mock } from "vitest";

import { parseAnnotationPosition } from "@zotlit/db";
import type { AnnotationPositionRaw } from "@zotlit/db";
import type {
  Observable,
  PageChangeCause,
  ReaderDocument,
  ReaderEvents,
  ReaderPage,
  Subpath,
} from "@zotlit/pdf-reader";
import type { PageViewport } from "@zotlit/pdf-reader/pdfjs";
import { editorApp } from "@zotlit/obsidian-kit/__fixtures__/editor-app.ts";
import { dispatchKey } from "@zotlit/obsidian-kit/__fixtures__/keymap.ts";
import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import type { PdfPosition, PdfTextStructure } from "@zotlit/pdf-structure";
import { TouchManager } from "@zotlit/pdfjs/lib";
import { testEvent } from "@zotlit/plugin-kernel/__fixtures__/event-stream.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { passAborted } from "@zotlit/plugin-kernel/abort-error.ts";
import { withRecentColor } from "@zotlit/plugin-kernel/annotation-colors.ts";
import type { EffectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { toInstant } from "@zotlit/plugin-kernel/worker/effect-clock.ts";
import type { Settings } from "@zotlit/plugin-services/core/settings/schema.ts";
import type { AttachmentResolution } from "@zotlit/plugin-services/obsidian/attachment-resolver/service.ts";
import type { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import type { WireAnnotation } from "@zotlit/plugin-services/obsidian/zotero-local-api/__fixtures__/zotero-local-api.ts";

import {
  markExternal,
  nextChange,
  writable,
  zoteroLibrary,
} from "./annotation-repository.ts";
import type { EditingCapability } from "#obsidian/annotation-repository/capability.ts";
import type {
  AnnotationList,
  AnnotationRecord,
  AnnotationRepositoryEvent,
  AnnotationState,
  CreateOutcome,
  HistoryOutcome,
} from "#obsidian/annotation-repository/service.ts";
import { IDLE } from "#obsidian/annotation-repository/write.ts";
import { ReaderSessionHost } from "#core/reader-session/session.ts";
import { wantedFields } from "#core/unsent-annotation/model.ts";
import type { UnsentAnnotation } from "#core/unsent-annotation/model.ts";
import { writtenObject } from "#obsidian/annotation-repository/online/written-object.ts";
import type { WritablePosition } from "#obsidian/annotation-repository/write.ts";
import { defaults } from "./settings.ts";

import type { AttachmentReads } from "#obsidian/pdf-annotation-editor/binding.ts";
import { MarkCreation } from "#obsidian/pdf-annotation-editor/creation.ts";
import type { AnnotationCreates } from "#obsidian/pdf-annotation-editor/creation.ts";
import type { Point } from "#obsidian/pdf-annotation-editor/hit-test.ts";
import {
  distance,
  TOUCH_SLOP,
} from "#obsidian/pdf-annotation-editor/hit-test.ts";
import type { HostedReader } from "#obsidian/pdf-annotation-editor/hosted-reader.ts";
import { MarkPopupHost } from "#obsidian/pdf-annotation-editor/mark-popup-host.ts";
import { bindingResources } from "#obsidian/pdf-annotation-editor/operations.ts";
import type { BindingWrites, CreateFailure } from "#obsidian/pdf-annotation-editor/operations.ts";
import { mountReaderKeymap } from "#obsidian/pdf-annotation-editor/reader-keymap.ts";
import type { HistoryVerb } from "#obsidian/pdf-annotation-editor/reader-keymap.ts";
import {
  current,
  ingestAnnotations,
  listenAnnotationEvents,
  makeReaderSurfaceModel,
} from "#obsidian/pdf-annotation-editor/reader-surface-model.ts";
import type { AnnotationFacts, ReaderSurface } from "#obsidian/pdf-annotation-editor/reader-surface-model.ts";
import { initialReaderSurfaceState } from "#obsidian/pdf-annotation-editor/reader-surface-state.ts";
import type { ReaderSurfaceState } from "#obsidian/pdf-annotation-editor/reader-surface-state.ts";
import { groupAnnotationsByPage } from "#obsidian/pdf-annotation-editor/render.ts";
import type { OverlayPageView } from "#obsidian/pdf-annotation-editor/render.ts";
import { MarkSelection } from "#obsidian/pdf-annotation-editor/selection.ts";
import type { AnnotationEdits, MarkSelectionDeps } from "#obsidian/pdf-annotation-editor/selection.ts";
import {
  DEFAULT_INK_WIDTH,
  DEFAULT_TEXT_FONT_SIZE,
  resolveToolColors,
} from "#obsidian/pdf-annotation-editor/tools.ts";
import type {
  AnnotationToolColors,
  InkWidth,
  TextFontSize,
  ToolColorStore,
} from "#obsidian/pdf-annotation-editor/tools.ts";

export const GLYPH = {
  c: "E",
  u: "E",
  rect: [58.0535, 726.9241, 64.1506, 737.4685],
  fontSize: 9.9626,
  fontName: "NimbusRomNo9L-Regu",
  rotation: 0,
  baseline: 726.9241,
};

export const GLYPH_CONTENT = { items: [{ str: "E", chars: [GLYPH] }] };

export const PAGE_BOX = [0, 0, 612, 792] as const;

export interface ViewportOptions {
  rotation?: number;
  scale?: number;
  userUnit?: number;
  box?: readonly [number, number, number, number];
}

export type FakeViewport = Omit<
  PageViewport,
  "convertToViewportPoint" | "convertToPdfPoint" | "clone"
> & {
  convertToViewportPoint(x: number, y: number): [number, number];
  convertToPdfPoint(x: number, y: number): [number, number];
  clone(options?: { scale?: number; rotation?: number }): FakeViewport;
};

export function viewport({
  rotation = 0,
  scale = 1,
  userUnit = 1,
  box = PAGE_BOX,
}: ViewportOptions = {}): FakeViewport {
  const total = scale * userUnit;
  const [x1, y1, x2, y2] = box;
  const axesSwap = rotation === 90 || rotation === 270;
  const convertToViewportPoint = (x: number, y: number): [number, number] => {
    switch (rotation) {
      case 90:
        return [total * (y - y1), total * (x - x1)];
      case 180:
        return [total * (x2 - x), total * (y - y1)];
      case 270:
        return [total * (y2 - y), total * (x2 - x)];
      default:
        return [total * (x - x1), total * (y2 - y)];
    }
  };
  const convertToPdfPoint = (x: number, y: number): [number, number] => {
    switch (rotation) {
      case 90:
        return [x1 + y / total, y1 + x / total];
      case 180:
        return [x2 - x / total, y1 + y / total];
      case 270:
        return [x2 - y / total, y2 - x / total];
      default:
        return [x1 + x / total, y2 - y / total];
    }
  };
  const [e, f] = convertToViewportPoint(0, 0);
  const [ax, bx] = convertToViewportPoint(1, 0);
  const [cy, dy] = convertToViewportPoint(0, 1);
  const width = total * (axesSwap ? y2 - y1 : x2 - x1);
  const height = total * (axesSwap ? x2 - x1 : y2 - y1);
  return {
    viewBox: [...box],
    userUnit,
    scale,
    rotation,
    offsetX: 0,
    offsetY: 0,
    transform: [ax - e, bx - f, cy - e, dy - f, e, f],
    width,
    height,
    rawDims: { pageWidth: width, pageHeight: height, pageX: 0, pageY: 0 },
    convertToViewportPoint,
    convertToPdfPoint,
    clone: ({ scale: next = scale, rotation: turned = rotation } = {}) =>
      viewport({ rotation: turned, scale: next, userUnit, box }),
  };
}

type FakeTextContent = typeof GLYPH_CONTENT;

export interface FakePageView {
  div: HTMLElement;
  viewport: FakeViewport;
  pdfPage: {
    view: number[];
    getTextContent: Mock<() => Promise<FakeTextContent>>;
  };
}

export function pageView(
  content: FakeTextContent = GLYPH_CONTENT,
): FakePageView {
  return {
    div: createDiv(),
    viewport: viewport({ scale: 1.5 }),
    pdfPage: pdfPage(content),
  };
}

export const pdfPage = (
  content: FakeTextContent = GLYPH_CONTENT,
): FakePageView["pdfPage"] => ({
  view: [0, 0, 612, 792],
  getTextContent: vi.fn(async () => content),
});

/** Pointer events go to the element with the capture, also after a repaint removes the touched one. */
function pointerTarget(
  touched: HTMLElement,
  pagesEl: HTMLElement,
  pointerId: number,
) {
  const start = touched.isConnected ? touched : pagesEl;
  let element: HTMLElement | null = start;
  while (element && !element.hasPointerCapture(pointerId))
    element = element.parentElement;
  return element ?? start;
}

export function finger(
  touched: HTMLElement,
  pagesEl: HTMLElement,
  { pageFits = false } = {},
) {
  new TouchManager({
    container: pagesEl,
    signal: new AbortController().signal,
  });
  return (from: Point, to: Point = from) => {
    const pointerId = 1;
    const send = (type: string, { x, y }: Point) => {
      pointerTarget(touched, pagesEl, pointerId).dispatchEvent(
        new PointerEvent(type, {
          clientX: x,
          clientY: y,
          pointerId,
          pointerType: "touch",
          bubbles: true,
          cancelable: true,
        }),
      );
    };
    const sendTouch = (type: string) =>
      touched.dispatchEvent(
        Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
          touches: [{ identifier: 0 }],
          changedTouches: [{ identifier: 0 }],
        }),
      );
    let swiped = false;
    const swipe = () => (swiped = true);
    send("pointerdown", from);
    sendTouch("touchstart");
    window.addEventListener("touchmove", swipe);
    const free = distance(from, to) >= TOUCH_SLOP && sendTouch("touchmove");
    const scrolled = free && !pageFits;
    window.removeEventListener("touchmove", swipe);
    if (scrolled) {
      send("pointercancel", to);
    } else {
      send("pointermove", to);
      send("pointerup", to);
    }
    return { scrolled, swiped };
  };
}

export function readerDocument(
  page: Pick<FakePageView, "pdfPage">,
  { bytes = new Uint8Array([37, 80, 68, 70]) }: { bytes?: Uint8Array } = {},
) {
  let live = true;
  const whileLive = <A>(value: () => A) =>
    vi.fn(async (pageIndex?: number) =>
      live && (pageIndex === undefined || pageIndex === 0)
        ? await value()
        : null,
    );
  const document_ = stubService<ReaderDocument>("ReaderDocument", {
    proxy: stubService<ReaderDocument["proxy"]>("PDFDocumentProxy", {
      numPages: 1,
      getPageLabels: vi.fn(async () => null),
    }),
    fingerprint: "fake-fingerprint",
    key: "attachments/rougier-2014.pdf",
    current: () => live,
    bytes: whileLive(() => bytes),
    page: whileLive(() => page.pdfPage) as ReaderDocument["page"],
    textContent: whileLive(() =>
      page.pdfPage.getTextContent(),
    ) as ReaderDocument["textContent"],
  });
  return {
    document: document_,
    retire: () => {
      live = false;
    },
  };
}

type Listeners = {
  [K in keyof ReaderEvents]: Set<ReaderEvents[K]>;
};

function observable<T>(initial: T) {
  let value = initial;
  const listeners = new Set<(next: T, previous: T) => void>();
  return {
    observable: {
      get: () => value,
      subscribe: (listener: (next: T, previous: T) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    } satisfies Observable<T>,
    set(next: T) {
      const previous = value;
      value = next;
      for (const listener of Array.from(listeners)) listener(next, previous);
    },
  };
}

function subpathOf(raw: string): Subpath {
  const params = new Map<string, string>(
    new URLSearchParams(raw.replace(/^#/, "")),
  );
  const page = params.has("page") ? Number(params.get("page")) : null;
  return {
    raw,
    page,
    offset: null,
    selection: null,
    annotation: null,
    passage: null,
    height: null,
    dest: null,
    zoom: null,
    search: null,
    params,
  };
}

export function contributionHost() {
  const tools = new Map<symbol, readonly ReaderTool[]>();
  const settings = new Map<symbol, readonly DisplaySetting[]>();
  const selection = new Map<symbol, SelectionActions>();
  const offers = { tools, "display-settings": settings, selection } as const;
  let hand: string | null = null;
  const tell = (on: boolean) => {
    for (const offer of tools.values())
      void offer.find(({ id }) => id === hand)?.held(on);
  };
  const take = (id: ReaderTool["id"] | null) => {
    tell(false);
    hand = id;
    tell(true);
  };
  const contribute = (kind: keyof typeof offers, value: never) => {
    const key = Symbol(kind);
    const offer: Map<symbol, unknown> = offers[kind];
    offer.set(key, value);
    return {
      replace: (next: never) => {
        if (offer.has(key)) offer.set(key, next);
      },
      putDown: () => take(null),
      [Symbol.dispose]: () => {
        offer.delete(key);
      },
    };
  };
  return {
    contribute: contribute as PdfReader["contribute"],
    take,
    get tools() {
      return [...tools.values()].flat();
    },
    get settings() {
      return [...settings.values()].flat();
    },
    get wordMarks() {
      return [...selection.values()][0]?.marks ?? null;
    },
  };
}

export function readerTextSelection() {
  let selected: TextSelectionState = null;
  const listeners = new Set<Parameters<ReaderTextSelection["subscribe"]>[0]>();
  const pagesChosen: number[] = [];
  const select = (next: TextSelectionState) => {
    const previous = selected;
    selected = next;
    for (const listener of listeners) listener(next, previous);
  };
  return {
    get: () => selected,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    clear: () => select(null),
    choosePage: (pageIndex) => {
      pagesChosen.push(pageIndex);
    },
    select,
    pagesChosen,
  } satisfies ReaderTextSelection & Record<string, unknown>;
}

export function pdfReader(
  page = pageView(),
  textSelection: ReaderTextSelection = readerTextSelection(),
) {
  const root = createDiv();
  const contributions = contributionHost();
  const container = root.createDiv();
  const listeners: Listeners = {
    document: new Set(),
    ready: new Set(),
    "page-rendered": new Set(),
    waiting: new Set(),
    "page-change": new Set(),
    subpath: new Set(),
    "window-migrated": new Set(),
  };
  const emit = <K extends keyof ReaderEvents>(
    event: K,
    payload: Parameters<ReaderEvents[K]>[0],
  ) => {
    for (const listener of Array.from(listeners[event]))
      (listener as (event: typeof payload) => void)(payload);
  };
  const document_ = observable<ReaderDocument | null>(null);
  let held: ReturnType<typeof readerDocument> | null = null;
  let rendered = false;
  let first = true;
  const readerPage = stubService<ReaderPage>("ReaderPage", {
    pageIndex: 0,
    get div() {
      return page.div as HTMLDivElement;
    },
    get viewport() {
      return page.viewport;
    },
    get rendered() {
      return rendered;
    },
  });
  const open = (next: ReturnType<typeof readerDocument>) => {
    held = next;
    document_.set(next.document);
    emit("document", { document: next.document });
    emit("ready", { document: next.document, first });
    first = false;
  };
  const navigate = vi.fn<HostedReader["navigate"]>(async () => "shown");
  const focus = vi.fn();
  const reader: HostedReader = {
    textSelection,
    root,
    container,
    state: stubService<HostedReader["state"]>("ReaderState", {}),
    document: document_.observable,
    pageAt: (pageIndex) => (held && pageIndex === 0 ? readerPage : null),
    renderedPages: () => (held && rendered ? [readerPage] : []),
    navigate,
    scrollBy: (pixels) => {
      container.scrollTop += pixels;
    },
    paperInView: () => container.getBoundingClientRect(),
    contribute: contributions.contribute,
    focus,
    on: (event, listener) => {
      listeners[event].add(listener as never);
      return () => listeners[event].delete(listener as never);
    },
  };
  return {
    reader,
    page,
    container,
    contributions,
    navigate,
    focus,
    get document() {
      return held?.document ?? null;
    },
    get listening(): number {
      return Object.values(listeners).reduce((sum, set) => sum + set.size, 0);
    },
    openDocument: (next = readerDocument(page)) => open(next),
    paintBeforeReady: () => {
      rendered = true;
    },
    renderFirstPage: () => {
      rendered = true;
      emit("page-rendered", { page: readerPage });
    },
    turnPage: (cause: PageChangeCause = "user") => {
      emit("page-change", { pageIndex: 1, previous: 0, cause });
    },
    navigateTo: (subpath: string) => {
      emit("subpath", { subpath: subpathOf(subpath) });
    },
    reloadDocument: (next = readerDocument(page)) => {
      held?.retire();
      held = null;
      rendered = false;
      document_.set(null);
      emit("document", { document: null });
      open(next);
    },
    closeDocument: () => {
      held?.retire();
      held = null;
      rendered = false;
      document_.set(null);
    },
  };
}

export type FakeReader = ReturnType<typeof pdfReader>;

export function annotation(
  key: string,
  type: AnnotationRecord["type"],
  position: unknown,
): AnnotationRecord {
  return {
    key,
    type,
    color: "#2ea8e5",
    comment: null,
    text: null,
    parentKey: "RGRPDF24",
    pageLabel: "1",
    sortIndex: "00000|000000|00000",
    tags: [],
    position: parseAnnotationPosition(
      position as AnnotationPositionRaw,
      "application/pdf",
    ),
    version: null,
    lock: null,
  };
}

export function attachmentReads(
  resolution: AttachmentResolution = { kind: "pending" },
): AttachmentReads & {
  resolveFile: Mock<AttachmentReads["resolveFile"]>;
  answer(next: AttachmentResolution): void;
} {
  const changes = Effect.runSync(PubSub.unbounded<void>());
  let current = resolution;
  return {
    resolveFile: vi.fn<AttachmentReads["resolveFile"]>(() =>
      Effect.sync(() => current),
    ),
    resolutionsChanged: Stream.fromPubSub(changes),
    answer(next: AttachmentResolution): void {
      current = next;
      PubSub.publishUnsafe(changes, undefined);
    },
  };
}

export function annotationReads(
  records: readonly AnnotationRecord[] = [],
  capability: EditingCapability = { kind: "writable" },
) {
  const events = testEvent<AnnotationRepositoryEvent>();
  const databaseSource = {
    kind: "zotero-db" as const,
    database: { userID: null, localUserKey: null, serverID: null },
    libraryID: 1,
    libraryRevision: 0,
  };
  let list: AnnotationList = {
    source: databaseSource,
    annotations: records,
  };
  let current = capability;
  const histories = new Map<string, number>();
  const eventStream = events.stream;
  const probeRuns = vi.fn(() => Effect.void);
  return {
    read: vi.fn(() => Effect.succeed(list)),
    peek: vi.fn(() =>
      Effect.succeed({
        value: list,
        status: "fresh" as const,
        settled: Promise.resolve(list),
      }),
    ),
    refresh: vi.fn(() => Effect.succeed(list)),
    capabilityFor: vi.fn(() => Effect.sync(() => current)),
    annotationState: vi.fn(() =>
      Effect.sync((): AnnotationState => ({
        mutation: { kind: "idle" },
        unsent: null,
        textDrafts: { comment: null, text: null },
        tagDraft: null,
        hidden: false,
        gone: false,
      })),
    ),
    textDraftFor: vi.fn(() => Effect.succeed(null)),
    editTextField: vi.fn(() => Effect.succeed(null)),
    submitTextField: vi.fn(() => Effect.succeed(IDLE)),
    editTags: vi.fn(() => Effect.succeed(null)),
    typeTag: vi.fn(() => Effect.void),
    submitTags: vi.fn(() => Effect.succeed(IDLE)),
    discardTextDraft: vi.fn(() => Effect.void),
    discardTagDraft: vi.fn(() => Effect.void),
    closeEditor: vi.fn(() => Effect.succeed({ kind: "saved" as const })),
    closeTagEditor: vi.fn(() => Effect.void),
    retryTextDraft: vi.fn(() => Effect.succeed(IDLE)),
    retryWrite: vi.fn(() => Effect.succeed(IDLE)),
    keepBothComments: vi.fn(() => Effect.succeed(IDLE)),
    saveTyped: Effect.void,
    discardConflict: vi.fn(() => Effect.void),
    patchColor: vi.fn(() => Effect.succeed(IDLE)),
    patchColors: vi.fn((keys: readonly string[]) =>
      Effect.succeed(keys.map(() => IDLE)),
    ),
    patchGeometry: vi.fn(() => Effect.succeed(IDLE)),
    deleteAnnotation: vi.fn(() => Effect.succeed(IDLE)),
    deleteAnnotations: vi.fn((keys: readonly string[]) =>
      Effect.succeed(keys.map(() => IDLE)),
    ),
    createAnnotation: vi.fn(
      (
        ..._create: Parameters<AnnotationCreates["createAnnotation"]>
      ): Effect.Effect<CreateOutcome> =>
        Effect.succeed({ kind: "created", annotationKey: "MADE2345" }),
    ),
    typeNewAnnotation: vi.fn(
      (
        ..._typed: Parameters<AnnotationCreates["typeNewAnnotation"]>
      ): Effect.Effect<void> => Effect.void,
    ),
    capability: Effect.sync(() => current),
    probe: Effect.suspend(probeRuns),
    probeRuns,
    hold: vi.fn(() =>
      Effect.succeed<Disposable>({ [Symbol.dispose]: () => {} }),
    ),
    openHistory: vi.fn((attachmentKey: string) =>
      Effect.sync(() => {
        histories.set(attachmentKey, (histories.get(attachmentKey) ?? 0) + 1);
      }),
    ),
    closeHistory: vi.fn((attachmentKey: string) =>
      Effect.sync(() => {
        const left = (histories.get(attachmentKey) ?? 1) - 1;
        if (left > 0) histories.set(attachmentKey, left);
        else histories.delete(attachmentKey);
      }),
    ),
    undo: vi.fn((_attachmentKey: string): Effect.Effect<HistoryOutcome> =>
      Effect.succeed({ kind: "idle" }),
    ),
    redo: vi.fn((_attachmentKey: string): Effect.Effect<HistoryOutcome> =>
      Effect.succeed({ kind: "idle" }),
    ),
    get histories(): ReadonlyMap<string, number> {
      return histories;
    },
    annotationsChanged: eventStream.pipe(
      Stream.filter(
        (
          event,
        ): event is Extract<
          AnnotationRepositoryEvent,
          { _tag: "annotations-changed" }
        > => event._tag === "annotations-changed",
      ),
      Stream.map(({ attachmentKey }) => attachmentKey),
    ),
    annotationChanged: eventStream.pipe(
      Stream.filter(
        (
          event,
        ): event is Extract<
          AnnotationRepositoryEvent,
          { _tag: "annotation-changed" }
        > => event._tag === "annotation-changed",
      ),
      Stream.map(({ annotationKey }) => annotationKey),
    ),
    capabilityChanges: eventStream.pipe(
      Stream.filter(
        (
          event,
        ): event is Extract<
          AnnotationRepositoryEvent,
          { _tag: "capability-changed" }
        > => event._tag === "capability-changed",
      ),
      Stream.as(undefined),
    ),
    sendCondition: Stream.make({ kind: "ready" as const }),
    setCapability(next: EditingCapability): void {
      current = next;
      events.emit({ _tag: "capability-changed" });
    },
    replace(attachmentKey: string, next: readonly AnnotationRecord[]): void {
      list = { source: databaseSource, annotations: next };
      events.emit({
        _tag: "annotations-changed",
        attachmentKey,
      });
    },
  };
}

export function capabilityGestures() {
  return {
    reportBlockedGesture: vi.fn(),
    allowEditing: vi.fn(),
    tellClosedEdit: vi.fn(() => Effect.void),
  };
}

export function markGestures() {
  return { revealAnnotation: vi.fn(), blockedPress: vi.fn() };
}

export function readerSettings(): Pick<
  PluginSettings["Service"],
  "current" | "update"
> {
  let current: Settings = { ...defaults };
  return {
    current: Effect.sync(() => current),
    update: (patchOrUpdater) =>
      Effect.sync(() => {
        const patch =
          typeof patchOrUpdater === "function"
            ? patchOrUpdater(current)
            : patchOrUpdater;
        current = { ...current, ...patch } as Settings;
        return current;
      }),
  };
}

export function toolColors(): ToolColorStore {
  let stored: AnnotationToolColors = {};
  let recent: readonly string[] = [];
  let inkWidth: InkWidth = DEFAULT_INK_WIDTH;
  let textFontSize: TextFontSize = DEFAULT_TEXT_FONT_SIZE;
  return {
    current: () => resolveToolColors(stored),
    set: (tool, color) => {
      stored = { ...stored, [tool]: color };
    },
    recent: () => recent,
    use: (color) => {
      recent = withRecentColor(recent, color);
    },
    inkWidth: () => inkWidth,
    setInkWidth: (width) => {
      inkWidth = width;
    },
    textFontSize: () => textFontSize,
    setTextFontSize: (size) => {
      textFontSize = size;
    },
  };
}

export { dispatchKey };

export function readerSurface(
  initial: Parameters<typeof initialReaderSurfaceState>[0],
): ReaderSurface {
  return {
    registry: makeAtomRegistry(),
    model: makeReaderSurfaceModel(initialReaderSurfaceState(initial)),
  };
}

export function selection<A>(
  { model }: ReaderSurface,
  select: (state: ReaderSurfaceState) => A,
  equals?: (a: A, b: A) => boolean,
): Atom.Atom<A> {
  const selected = Atom.map(model.state, select);
  return equals ? Atom.withEquality(selected, equals) : selected;
}

export const READER_NOW = toInstant(
  DateTime.makeUnsafe("2026-09-17T10:00:00Z"),
);

export interface ReaderSurfacesOptions {
  containerEl: HTMLElement;
  page: OverlayPageView;
  records: readonly AnnotationRecord[];
  capability?: EditingCapability;
  annotations: AnnotationEdits & AnnotationCreates & AnnotationFacts;
  bridge: Pick<
    EffectBridge,
    "runSync" | "runPromiseExit" | "runAndForget" | "subscribe"
  >;
  structure?: PdfTextStructure | null | (() => PdfTextStructure | null);
  sortIndex?: (position: PdfPosition) => Promise<string | null>;
  adjustRange?: MarkSelectionDeps["adjustRange"];
  textRotation?: MarkSelectionDeps["textRotation"];
  colors?: ToolColorStore;
  isMacOS?: boolean;
  notifier?: ReturnType<typeof testNotifier>;
  currentPage?: () => number | null;
  /** The reader's scroller of pages; the view's container by default. */
  pagesEl?: () => HTMLElement | null;
  readerSelection?: ReaderTextSelection;
  nextPage?: OverlayPageView;
}

export function readerSurfaces({
  containerEl,
  page,
  nextPage,
  records,
  capability = { kind: "writable" },
  annotations,
  bridge,
  structure = null,
  sortIndex = async () => null,
  adjustRange = async () => null,
  textRotation = () => 0,
  colors = toolColors(),
  isMacOS = false,
  notifier = testNotifier(),
  currentPage = () => 0,
  pagesEl = () => containerEl,
  readerSelection = readerTextSelection(),
}: ReaderSurfacesOptions) {
  const parent: HoverParent = { hoverPopover: null };
  const draggedOut = vi.fn<NonNullable<MarkSelectionDeps["dragOut"]>>();
  const scope = EffectScope.makeUnsafe();
  let closed = false;
  const { registry, writes } = Effect.runSync(
    bindingResources.pipe(EffectScope.provide(scope)),
  );
  const running = new Set<Fiber.Fiber<unknown>>();
  const trackedWrites: BindingWrites = (effect) => {
    const run = writes(effect);
    running.add(run);
    run.addObserver(() => running.delete(run));
    return run;
  };
  const surface: ReaderSurface = {
    registry,
    model: makeReaderSurfaceModel(
      initialReaderSurfaceState({
        colors: colors.current(),
        capability,
        now: READER_NOW,
      }),
    ),
  };
  const viewHold = bridge.runSync(annotations.hold(["RGRPDF24"]));
  let held = records;
  ingestAnnotations(surface, held, { annotations, bridge });
  const listening = listenAnnotationEvents(surface, "RGRPDF24", {
    annotations,
    bridge,
  });
  const gestures = {
    revealAnnotation: vi.fn(),
    blockedPress: vi.fn(),
    reportBlockedGesture: vi.fn(),
    allowEditing: vi.fn(),
    tellClosedEdit: vi.fn(() => Effect.void),
  };
  const reportCreateFailure = vi.fn<(failure: CreateFailure) => void>();
  const commentClosed = vi.fn<(annotationKey: string) => void>();
  const focusReader = vi.fn();
  const contributions = contributionHost();
  const reported: (readonly string[])[] = [];
  const session = new ReaderSessionHost({
    source: "obsidian-pdf",
    navigate: vi.fn(),
    select: vi.fn(),
  });
  const navigated: string[] = [];
  const revealed: string[] = [];
  const revealedWith: { commenting?: boolean }[] = [];
  const popup = {
    contains: (node: Node | null) => host.contains(node),
    sync: () => host.sync(),
  };
  const app = editorApp();
  const creation = new MarkCreation({
    app,
    containerEl,
    popup,
    attachmentKey: "RGRPDF24",
    pages: () =>
      [page, ...(nextPage ? [nextPage] : [])].map((view, pageIndex) => ({
        pageIndex,
        view,
      })),
    records: () => held,
    structure: typeof structure === "function" ? structure : () => structure,
    repaint: vi.fn(),
    reveal: (annotationKey, options = {}) => {
      revealed.push(annotationKey);
      revealedWith.push(options);
      selection.reveal(annotationKey, options);
    },
    reportBlockedGesture: gestures.reportBlockedGesture,
    reportCreateFailure,
    commentClosed,
    notifier: notifier.service,
    pagesEl,
    currentPage,
    reader: contributions,
    focusReader,
    colors,
    surface,
    recolor: (annotationKey, color) =>
      selection.recolor([annotationKey], color),
    readerSelection,
    annotations,
    bridge,
    writes: trackedWrites,
    now: () => READER_NOW,
  });
  const selection = new MarkSelection({
    app,
    renderComment: (el, html) => {
      el.setText(html);
      return () => el.empty();
    },
    libraryTagNames: async () => [],
    containerEl,
    pagesEl,
    popup,
    selectionSurfaces: session,
    marks: () =>
      current(surface).marksVisible ? groupAnnotationsByPage(held) : new Map(),
    records: () => held,
    pageAt: (pageIndex) => (pageIndex === 0 ? page : null),
    repaint: vi.fn(),
    navigate: (key) => navigated.push(key),
    report: (keys) => reported.push(keys),
    annotations,
    bridge,
    writes,
    notifier: notifier.service,
    colors,
    surface,
    gestures,
    creation: () => creation,
    readerSelection,
    sortIndex,
    adjustRange,
    textRotation,
    now: () => READER_NOW,
    dragOut: draggedOut,
  });
  selection.load();
  const view: { scope: Scope | null; app: typeof app } = { scope: null, app };
  const stepped: HistoryVerb[] = [];
  const unmountKeymap = mountReaderKeymap(
    view,
    {
      escape: () => selection.escape() || creation.escape(),
      undo: () => stepped.push("undo"),
      redo: () => stepped.push("redo"),
      copy: () => selection.copy(),
      selectAll: () => creation.selectPage(),
    },
    { isMacOS },
  );
  const host = new MarkPopupHost({
    parent,
    doc: () => containerEl.doc,
    surface,
    viewEl: containerEl,
    pagesEl,
    scrollBy: (pixels) => {
      const pages = pagesEl();
      if (pages) pages.scrollTop += pixels;
    },
    paperInView: () => pagesEl()?.getBoundingClientRect() ?? new DOMRect(),
    shown: () => true,
    variants: {
      selected: {
        anchor: () => selection.anchor(),
        text: () => selection.text(),
        render: (content) => selection.popupView(content),
      },
      create: {
        anchor: () => creation.anchor(),
        text: () => creation.text(),
        render: () => creation.popupView(),
        unanchored: (popup) => creation.unanchored(popup),
      },
    },
  });

  return {
    app,
    surface,
    host,
    selection,
    creation,
    session,
    parent,
    colors,
    gestures,
    reportCreateFailure,
    commentClosed,
    draggedOut,
    notices: notifier.notices,
    focusReader,
    take: contributions.take,
    reported,
    navigated,
    revealed,
    revealedWith,
    stepped,
    drawn: (): readonly AnnotationRecord[] => held,
    async settled() {
      while (running.size > 0)
        await Effect.runPromise(Fiber.awaitAll([...running]));
    },
    replace(next: readonly AnnotationRecord[]) {
      held = next;
      if (!closed) ingestAnnotations(surface, next, { annotations, bridge });
    },
    sync() {
      if (!closed) host.sync();
    },
    key(init: KeyboardEventInit, target: EventTarget = containerEl) {
      return dispatchKey(view.scope!, init, target);
    },
    [Symbol.dispose]() {
      if (closed) return;
      closed = true;
      unmountKeymap();
      selection[Symbol.dispose]();
      creation[Symbol.dispose]();
      host[Symbol.dispose]();
      session[Symbol.dispose]();
      listening.dispose();
      viewHold[Symbol.dispose]();
      Effect.runFork(EffectScope.close(scope, Exit.void));
    },
  };
}

export function wireOf(record: AnnotationRecord): WireAnnotation {
  return {
    key: record.key,
    version: record.version ?? 1,
    type: record.type,
    ...(record.color !== null && { color: record.color }),
    ...(record.comment !== null && { comment: record.comment }),
    ...(record.text !== null && { text: record.text }),
    ...(record.pageLabel !== null && { pageLabel: record.pageLabel }),
    sortIndex: record.sortIndex,
    position:
      record.position.kind === "unknown"
        ? record.position.raw
        : record.position,
    tags: record.tags,
  };
}

function newMarksOf(records: readonly UnsentAnnotation[]) {
  return records.flatMap((record) => {
    if (typeof record.server !== "string" || record.wish.kind !== "save")
      return [];
    const fields = wantedFields(record.wish.changes);
    const item = writtenObject(record, { kind: "create", fields });
    if (!("annotationType" in item)) return [];
    return {
      key: record.key,
      type: item.annotationType,
      ...(item.annotationText !== undefined && { text: item.annotationText }),
      comment: item.annotationComment,
      color: item.annotationColor,
      pageLabel: item.annotationPageLabel,
      sortIndex: item.annotationSortIndex,
      position: JSON.parse(item.annotationPosition) as WritablePosition,
    };
  });
}

export async function repositoryOver(
  stack: AsyncDisposableStack,
  records: readonly AnnotationRecord[],
  { external }: { external?: readonly string[] } = {},
) {
  const zotero = zoteroLibrary(records.map(wireOf));
  const {
    repository,
    service,
    bridge,
    requests,
    client,
    dbEvents,
    prefEvents,
    localApiService,
    runtime,
    adjustLayerClock,
    held,
    disk,
    arrived,
  } = await writable(stack, zotero.answers, { external });
  const list = await repository.read("RGRPDF24");
  return {
    held,
    repository,
    service,
    bridge,
    zotero,
    disk,
    arrived: () => runtime.runPromise(arrived),
    newMarks: {
      get stored() {
        return newMarksOf(disk.records());
      },
      /** Each new mark as its first save gave it to the device, also when that save failed. */
      get firstSaves() {
        const first = new Map(
          disk.given.toReversed().map((record) => [record.key, record]),
        );
        return newMarksOf([...first.values()].toReversed()).map(
          ({ key: _key, ...mark }) => mark,
        );
      },
    },
    requests,
    list,
    localApiService,
    adjustRepositoryClock(duration: Duration.Input): Promise<void> {
      return runtime.runPromise(adjustLayerClock(duration));
    },
    openZotero(): Promise<void> {
      zotero.open();
      return runtime.runPromise(service.probe);
    },
    importFromPdf(key: string): void {
      markExternal(client, key);
      dbEvents.emit("changed");
    },
    async switchDatabase(): Promise<void> {
      zotero.quit();
      const lost = nextChange(repository);
      prefEvents.emit("resolved-changed");
      await lost;
      client.sqlite.exec(
        "update settings set value = 'Zzzz11119999' where setting = 'localAPI' and key = 'serverID'",
      );
      const moved = nextChange(repository);
      dbEvents.emit("changed");
      await moved;
      await repository.read("RGRPDF24");
    },
  };
}

export async function readerOverZotero(
  stack: AsyncDisposableStack,
  {
    external,
    annotations,
    ...options
  }: Omit<ReaderSurfacesOptions, "annotations" | "bridge"> & {
    external?: readonly string[];
    annotations?: ReaderSurfacesOptions["annotations"];
  },
) {
  const zoteroSide = await repositoryOver(stack, options.records, {
    external,
  });
  const { repository, service, bridge, list, held } = zoteroSide;
  const reader = stack.use(
    readerSurfaces({
      ...options,
      records: list?.annotations ?? [],
      annotations: annotations ?? service,
      bridge,
    }),
  );
  held[Symbol.dispose]();
  let open = true;
  stack.defer(() => {
    open = false;
  });
  const draw = (next: AnnotationList | null | undefined) => {
    if (!open || !next) return;
    reader.replace(next.annotations);
    reader.sync();
  };
  stack.defer(
    repository.listen("annotations-changed", (attachmentKey) => {
      draw(repository.peek(attachmentKey)?.value);
      void repository.read(attachmentKey).then(draw).catch(passAborted);
    }),
  );
  return { ...reader, ...zoteroSide, closeRuntime: () => stack.disposeAsync() };
}
