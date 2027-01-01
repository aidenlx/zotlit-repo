import type {
  PageChangeCause,
  PdfEngine,
  PdfReader,
  ReaderPage,
} from "#/core/index.ts";

import { mountReader } from "#/core/index.ts";
import { testHost } from "#test/host.ts";
import { buildPdf, bytesSource, pagesPdf } from "#test/pdf.ts";
import {
  addStyle,
  fixtureSource,
  installStyles,
  mountFixture,
  openWindow,
  nextEvent,
  observeFor,
  pause,
  scrollHandled,
  stateWhere,
  testEngine,
  until,
  within,
} from "#test/reader.ts";

export interface ViewerReport {
  readonly textLayer: {
    readonly pages: number;
    readonly textLayers: number;
    readonly text: string;
    readonly expected: string;
    readonly language: string;
    readonly expectedLanguage: string;
  };
  readonly layers: {
    readonly draws: number;
    readonly renders: number;
    readonly sameAbove: boolean;
    readonly sameBelow: boolean;
    readonly aboveAfterText: boolean;
    readonly belowBeforeText: boolean;
    readonly belowAfterCanvas: boolean;
    readonly marker: boolean;
    readonly scale: number;
  };
  readonly rotated: {
    readonly settled: number;
    readonly zoomed: number;
  };
  readonly pinch: {
    readonly wheelZoomed: boolean;
    readonly renderedAfterPan: boolean;
    readonly pinchZoomed: boolean;
    readonly renderedDuringPinch: boolean;
    readonly renderedOnRelease: boolean;
    readonly renderedAfterDraw: boolean;
  };
  readonly posterPixels: number;
  readonly rendered: {
    readonly events: number;
    readonly allJoined: boolean;
    readonly renderedPages: readonly number[];
    readonly early: readonly [string, string];
    readonly failed: readonly [string, string];
  };
  readonly causes: {
    readonly first: readonly Change[];
    readonly reopened: readonly Change[];
    readonly reopenedAt: number;
    readonly position: unknown;
    readonly navigated: readonly Change[];
    readonly scrolled: readonly Change[];
    readonly named: readonly Change[];
  };
  readonly reload: {
    readonly events: readonly string[];
    readonly oldCurrent: boolean;
    readonly newCurrent: boolean;
    readonly pendingRender: string;
    readonly disposed: number;
    readonly attached: number;
    readonly pageIndex: readonly [number, number];
    readonly scale: readonly [number, number];
    readonly reads: number;
    readonly migrated: readonly string[];
    readonly migratedPage: number;
  };
  readonly shorter: {
    readonly pageIndex: number;
    readonly painted: boolean | null;
    readonly errors: readonly string[];
  };
  readonly deferred: {
    readonly readsHidden: number;
    readonly statusHidden: string;
    readonly readsShown: number;
    readonly ready: boolean;
  };
  readonly redraw: {
    readonly scrollTop: readonly [number, number, number];
    readonly changes: number;
    readonly repainted: readonly number[];
    readonly repaintedByOne: readonly number[];
    readonly settled: boolean;
  };
  readonly popout: {
    readonly ready: boolean;
    readonly frameFonts: number;
    readonly mainFonts: number;
    readonly movedPage: number;
    readonly movedTo: boolean;
    readonly pagePixels: number;
    readonly openedDiff: number;
    readonly movedDiff: number;
  };
}

interface Change {
  readonly pageIndex: number;
  readonly previous: number;
  readonly cause: PageChangeCause;
}

async function textLayer(
  engine: PdfEngine,
): Promise<ViewerReport["textLayer"]> {
  using language = new DisposableStack();
  const { documentElement } = globalThis.document;
  language.adopt(documentElement.lang, (before) => {
    documentElement.lang = before;
  });
  documentElement.lang = "ja";
  using mounted = mountFixture(engine, {
    source: fixtureSource("pdf-reader/mock-form.pdf"),
  });
  const { reader } = mounted;
  const document = await within("mock-form ready", reader.whenReady());
  const page = await within("mock-form page 1", reader.whenRendered(0));
  const proxy = await document!.page(0);
  const content = await proxy!.getTextContent({
    includeChars: true,
    disableNormalization: true,
  });
  return {
    pages: reader.container.querySelectorAll('.page[data-page-number="1"]')
      .length,
    textLayers: page!.div.querySelectorAll(".textLayer").length,
    language:
      page!.textLayer?.querySelector("span")?.closest<HTMLElement>("[lang]")
        ?.lang ?? "",
    expectedLanguage: content.lang ?? "",
    text: page!.textLayer?.textContent ?? "",
    expected: content.items
      .map((item) => ("str" in item ? item.str : ""))
      .join(""),
  };
}

async function layers(engine: PdfEngine): Promise<ViewerReport["layers"]> {
  let draws = 0;
  using mounted = mountFixture(engine, {
    source: fixtureSource("pdf-reader/navigation.pdf"),
    extensions: [
      {
        id: "probe",
        drawPage: (page, layer) => {
          draws++;
          const marker = layer.ownerDocument.createElement("span");
          marker.dataset.probe = String(page.pageIndex);
          layer.replaceChildren(marker);
        },
      },
    ],
  });
  const { reader } = mounted;
  let renders = 0;
  reader.on("page-rendered", () => {
    renders++;
  });
  await within("navigation ready", reader.whenReady());
  const page = (await within("page 1", reader.whenRendered(0)))!;
  await within("settled", reader.settled());
  const above = page.layer("probe/probe");
  const below = page.layer("under", { order: "below-text" });
  reader.set({ zoom: 2 });
  await within("page 1 after zoom", reader.whenRendered(0));
  await within("settled after zoom", reader.settled());
  const text = page.textLayer!;
  const canvas = page.div.querySelector(":scope > .canvasWrapper")!;
  const follows = (first: Node, second: Node) =>
    (first.compareDocumentPosition(second) &
      Node.DOCUMENT_POSITION_FOLLOWING) !==
    0;
  return {
    draws,
    renders,
    sameAbove:
      page.layer("probe/probe") === above && above.parentNode === page.div,
    sameBelow:
      page.layer("under", { order: "below-text" }) === below &&
      below.parentNode === page.div,
    aboveAfterText: follows(text, above),
    belowBeforeText: follows(below, text),
    belowAfterCanvas: follows(canvas, below),
    marker: above.querySelector('[data-probe="0"]') !== null,
    scale: reader.state.get().scale,
  };
}

async function rotated(engine: PdfEngine): Promise<ViewerReport["rotated"]> {
  using mounted = mountFixture(engine, {
    source: fixtureSource("excerpt-rendering/excerpt-rendering.pdf"),
    subpath: "#page=2",
  });
  const { reader } = mounted;
  await within("rotated ready", reader.whenReady());
  await within("rotated settled", reader.settled());
  const settled = reader.state.get().pageIndex;
  reader.set({ zoom: 2 });
  await within(
    "rotated zoom",
    stateWhere(reader, ({ scale }) => scale === 2),
  );
  await within("rotated settled after zoom", reader.settled());
  return { settled, zoomed: reader.state.get().pageIndex };
}

async function pinch(engine: PdfEngine): Promise<ViewerReport["pinch"]> {
  using mounted = mountFixture(engine, {
    source: bytesSource("pinch.pdf", pagesPdf(1)),
  });
  const { reader } = mounted;
  const page = (await within("pinch page", reader.whenRendered(0)))!;
  await within("before pinch", reader.settled());
  const target = reader.container;
  const touch = (type: string, ...xs: number[]) => {
    const touches = xs.map(
      (x, identifier) =>
        new Touch({ identifier, target, clientX: x, screenX: x, clientY: 200 }),
    );
    target.dispatchEvent(
      new TouchEvent(type, {
        bubbles: true,
        touches,
        changedTouches: touches,
        cancelable: true,
      }),
    );
  };
  const start = reader.state.get().scale;
  target.dispatchEvent(
    new WheelEvent("wheel", {
      bubbles: true,
      cancelable: true,
      ctrlKey: true,
      deltaY: -60,
    }),
  );
  const wheel = reader.state.get().scale;
  touch("touchstart", 250, 350);
  touch("touchmove", 230, 330);
  touch("touchcancel");
  const renderedAfterPan = page.rendered;
  touch("touchstart", 250, 350);
  touch("touchmove", 200, 400);
  touch("touchmove", 150, 450);
  const renderedDuringPinch = page.rendered;
  touch("touchend");
  const renderedOnRelease = page.rendered;
  await within("pinch redraw", reader.whenRendered(0));
  return {
    wheelZoomed: wheel > start,
    renderedAfterPan,
    pinchZoomed: reader.state.get().scale > wheel,
    renderedDuringPinch,
    renderedOnRelease,
    renderedAfterDraw: page.rendered,
  };
}

/** pdf.js loads a page after it laid out the sheet of that page with the size of page 1. */
async function posterPixels(engine: PdfEngine): Promise<number> {
  using mounted = mountFixture(engine, {
    source: bytesSource(
      "poster.pdf",
      buildPdf([
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 4000 5000] >>",
      ]),
    ),
    subpath: "#page=2",
  });
  const { reader } = mounted;
  const poster = await within("poster drawn", reader.whenRendered(1));
  await within("poster settled", reader.settled());
  const canvases = [...poster!.div.querySelectorAll("canvas")];
  return Math.max(...canvases.map(({ width, height }) => width * height));
}

async function rendered(engine: PdfEngine): Promise<ViewerReport["rendered"]> {
  const gate = Promise.withResolvers<void>();
  using mounted = mountFixture(engine, {
    source: fixtureSource("pdf-reader/navigation.pdf", { gate: gate.promise }),
  });
  const { reader } = mounted;
  const answer = (page: Promise<unknown>) =>
    Promise.race([
      page.then((value) => (value === null ? "null" : "page")),
      pause(2000).then(() => "pending"),
    ]);
  const pastEnd = reader.whenRendered(99);
  const first = reader.whenRendered(0);
  gate.resolve();
  const joined: boolean[] = [];
  reader.on("page-rendered", ({ page }) => {
    joined.push(page.rendered && (page.textLayer?.childElementCount ?? 0) > 0);
  });
  await within("navigation ready", reader.whenReady());
  await within("settled", reader.settled());
  reader.set({ zoom: 1.5 });
  await within("settled after zoom", reader.settled());
  const corruptGate = Promise.withResolvers<void>();
  using corrupt = mountFixture(engine, {
    source: fixtureSource("excerpt-rendering/corrupt.pdf", {
      gate: corruptGate.promise,
    }),
  });
  const whileLoading = answer(corrupt.reader.whenRendered(0));
  corruptGate.resolve();
  await within(
    "the corrupt file fails",
    stateWhere(corrupt.reader, ({ status }) => status === "failed"),
  );
  const afterFailure = answer(corrupt.reader.whenRendered(0));
  return {
    events: joined.length,
    allJoined: joined.every(Boolean),
    renderedPages: reader.renderedPages().map((page) => page.pageIndex),
    early: [await answer(first), await answer(pastEnd)],
    failed: [await whileLoading, await afterFailure],
  };
}

function recordChanges(changes: Change[]) {
  return (change: Change) => {
    changes.push({
      pageIndex: change.pageIndex,
      previous: change.previous,
      cause: change.cause,
    });
  };
}

async function causes(engine: PdfEngine): Promise<ViewerReport["causes"]> {
  const host = testHost("navigation.pdf");
  const first: Change[] = [];
  {
    using mounted = mountFixture(engine, {
      host,
      source: fixtureSource("pdf-reader/navigation.pdf"),
    });
    const { reader } = mounted;
    reader.on("page-change", recordChanges(first));
    await within("first ready", reader.whenReady());
    await within("first settled", reader.settled());
    const fifth = reader.pageAt(4)!;
    const turned = nextEvent(
      reader,
      "page-change",
      ({ pageIndex }) => pageIndex === 4,
    );
    reader.container.scrollTop = fifth.div.offsetTop - 60;
    await within("scrolled to page 5", turned);
    await within("first settled again", reader.settled());
  }
  const reopened: Change[] = [];
  using mounted = mountFixture(engine, {
    host,
    source: fixtureSource("pdf-reader/navigation.pdf"),
  });
  const { reader } = mounted;
  reader.on("page-change", recordChanges(reopened));
  await within("reopened ready", reader.whenReady());
  await within("reopened settled", reader.settled());
  await within(
    "restored to page 5",
    stateWhere(reader, ({ pageIndex }) => pageIndex === 4),
  );
  const restored = [...reopened];
  const reopenedAt = reader.state.get().pageIndex;
  const position = reader.position();
  const navigated: Change[] = [];
  const offNavigated = reader.on("page-change", recordChanges(navigated));
  const navigationScroll = scrollHandled(reader.container);
  await reader.navigate({ pageIndex: 1 });
  await within("navigated settled", reader.settled());
  await within("the navigation scroll", navigationScroll);
  offNavigated();
  const scrolled: Change[] = [];
  reader.on("page-change", recordChanges(scrolled));
  const away = nextEvent(reader, "page-change");
  reader.container.scrollTop += reader.pageAt(1)!.div.clientHeight * 2;
  await within("scrolled away", away);
  await within("settled after the scroll", reader.settled());
  return {
    first,
    reopened: restored,
    reopenedAt,
    position,
    navigated,
    scrolled,
    named: await namedAction(engine),
  };
}

async function namedAction(engine: PdfEngine): Promise<readonly Change[]> {
  using mounted = mountFixture(engine, {
    source: bytesSource(
      "named-action.pdf",
      pagesPdf(3, {
        0: "<< /Type /Annot /Subtype /Link /Rect [72 600 300 700] /Border [0 0 0] /A << /S /Named /N /NextPage >> >>",
      }),
    ),
  });
  const { reader } = mounted;
  await within("named ready", reader.whenReady());
  await within("named settled", reader.settled());
  const linkOf = () =>
    reader.pageAt(0)!.div.querySelector<HTMLAnchorElement>(".linkAnnotation a");
  await until("the named-action link", () => linkOf() !== null);
  const link = linkOf()!;
  const named: Change[] = [];
  reader.on("page-change", recordChanges(named));
  const turned = nextEvent(reader, "page-change");
  link.click();
  await within("named page change", turned);
  return named;
}

async function reload(engine: PdfEngine): Promise<ViewerReport["reload"]> {
  const source = fixtureSource("pdf-reader/navigation.pdf");
  let disposed = 0;
  let attached = 0;
  const events: string[] = [];
  using other = openWindow();
  using mounted = mountFixture(engine, {
    source,
    extensions: [
      {
        id: "lifetime",
        attach: ({ reader }) => {
          attached++;
          reader.on("document", ({ document }) => {
            events.push(document === null ? "document:null" : "document");
          });
          reader.on("ready", ({ first }) => {
            events.push(`ready:${first}`);
          });
          return {
            [Symbol.dispose]: () => {
              disposed++;
            },
          };
        },
      },
    ],
  });
  const { reader, element } = mounted;
  const old = (await within("ready", reader.whenReady()))!;
  await within("settled", reader.settled());
  await reader.navigate({ pageIndex: 2 });
  await within("settled at page 3", reader.settled());
  const before = reader.state.get();
  const pending = reader.whenRendered(7);
  const ready = nextEvent(reader, "ready");
  source.change();
  const answer = await within("pending render", pending);
  const { document } = await within("reloaded", ready);
  await within("settled after reload", reader.settled());
  const after = reader.state.get();
  const reloaded = [...events];
  const newCurrent = document.current();
  events.length = 0;
  const migratedReady = nextEvent(reader, "ready");
  reader.on("window-migrated", ({ window }) => {
    const moved = window === other.document.defaultView;
    events.push(moved ? "window-migrated" : "other");
  });
  other.document.body.append(element);
  reader.windowMigrated();
  await within("ready after window migration", migratedReady);
  await within("settled after window migration", reader.settled());
  return {
    events: reloaded,
    oldCurrent: old.current(),
    newCurrent,
    pendingRender: answer === null ? "null" : "page",
    disposed,
    attached,
    pageIndex: [before.pageIndex, after.pageIndex],
    scale: [before.scale, after.scale],
    reads: source.reads,
    migrated: [...events],
    migratedPage: reader.state.get().pageIndex,
  };
}

/** The file changes under the tab to a version that ends before the page the reader shows. */
async function shorter(engine: PdfEngine): Promise<ViewerReport["shorter"]> {
  let bytes = pagesPdf(12);
  const listeners = new Set<() => void>();
  using mounted = mountFixture(engine, {
    source: {
      key: "shorter.pdf",
      name: "shorter.pdf",
      read: async () => bytes.slice(),
      watch: (onChange) => {
        listeners.add(onChange);
        return () => {
          listeners.delete(onChange);
        };
      },
    },
  });
  const { reader } = mounted;
  await within("ready", reader.whenReady());
  await within("settled", reader.settled());
  await reader.navigate({ pageIndex: 11 });
  await within("settled at page 12", reader.settled());
  const errors: string[] = [];
  const { error } = console;
  console.error = (...args: unknown[]) => {
    const line = args.map(String).join(" ");
    if (line.includes("pageNumber")) errors.push(line);
  };
  try {
    bytes = pagesPdf(3);
    const ready = nextEvent(reader, "ready");
    for (const listener of listeners) listener();
    await within("reloaded", ready);
    await within("settled after the reload", reader.settled());
  } finally {
    console.error = error;
  }
  return {
    pageIndex: reader.state.get().pageIndex,
    painted: reader.pageAt(2)?.rendered ?? null,
    errors,
  };
}

async function deferred(engine: PdfEngine): Promise<ViewerReport["deferred"]> {
  const source = fixtureSource("pdf-reader/navigation.pdf");
  using other = openWindow();
  using mounted = mountFixture(engine, { source, deferUntilVisible: true });
  const { reader, element } = mounted;
  addStyle(element, "display: none;");
  source.change();
  other.document.body.append(element);
  reader.windowMigrated();
  await observeFor(
    300,
    "the hidden reader reads nothing while it stays hidden",
  );
  const readsHidden = source.reads;
  const statusHidden = reader.state.get().status;
  element.style.display = "";
  const document = await within("deferred ready", reader.whenReady());
  return {
    readsHidden,
    statusHidden,
    readsShown: source.reads,
    ready: document !== null,
  };
}

async function redraw(engine: PdfEngine): Promise<ViewerReport["redraw"]> {
  using mounted = mountFixture(engine, {
    source: fixtureSource("pdf-reader/navigation.pdf"),
  });
  const { reader } = mounted;
  await within("ready", reader.whenReady());
  const navigationScroll = scrollHandled(reader.container);
  await reader.navigate({ pageIndex: 1, top: 400 });
  await within("settled", reader.settled());
  await within("the navigation scroll", navigationScroll);
  let changes = 0;
  reader.on("page-change", () => {
    changes++;
  });
  const repainted: number[] = [];
  reader.on("page-rendered", ({ page }: { readonly page: ReaderPage }) => {
    repainted.push(page.pageIndex);
  });
  const start = reader.container.scrollTop;
  await within("redraw page 2", reader.redraw(1));
  const afterOne = reader.container.scrollTop;
  const repaintedByOne = [...repainted];
  await within("redraw all", reader.redraw());
  let settled = false;
  await within("settled after redraw", reader.settled());
  settled = true;
  await observeFor(
    300,
    "no page change and no scroll after the redraw settles",
  );
  return {
    scrollTop: [start, afterOne, reader.container.scrollTop],
    changes,
    repainted,
    repaintedByOne,
    settled,
  };
}

async function popout(engine: PdfEngine): Promise<ViewerReport["popout"]> {
  using other = openWindow();
  const frameDocument = other.document;
  const element = frameDocument.createElement("div");
  addStyle(element, "position: relative; width: 760px; height: 540px;");
  frameDocument.body.append(element);
  const reader = mountReader(element, {
    engine,
    host: testHost(),
    hostContext: null,
    kind: "view",
    source: fixtureSource("rougier-2014/rougier-2014.pdf"),
  });
  try {
    const opened = await within("pop-out ready", reader.whenReady());
    await reader.navigate({ pageIndex: 2 });
    await within("pop-out settled", reader.settled());
    const families = new Set(
      [...frameDocument.fonts].map((face) => face.family),
    );
    return {
      ready: opened !== null,
      frameFonts: families.size,
      mainFonts: [...document.fonts].filter((face) => families.has(face.family))
        .length,
      ...(await moved(engine, frameDocument, await pagePixels(reader, 2))),
    };
  } finally {
    reader[Symbol.dispose]();
  }
}

async function moved(
  engine: PdfEngine,
  frameDocument: Document,
  opened: Uint32Array,
): Promise<Omit<ViewerReport["popout"], "ready" | "frameFonts" | "mainFonts">> {
  using mounted = mountFixture(engine, {
    source: fixtureSource("rougier-2014/rougier-2014.pdf"),
  });
  const { reader, element } = mounted;
  await within("ready before move", reader.whenReady());
  await reader.navigate({ pageIndex: 2 });
  await within("settled before move", reader.settled());
  const inMain = await pagePixels(reader, 2);
  const ready = nextEvent(reader, "ready");
  frameDocument.body.append(element);
  reader.windowMigrated();
  await within("ready after move", ready);
  await within("settled after move", reader.settled());
  const movedPage = reader.state.get().pageIndex;
  await reader.navigate({ pageIndex: 2 });
  return {
    movedPage,
    movedTo: reader.root.ownerDocument === frameDocument,
    pagePixels: inMain.length,
    openedDiff: changedPixels(inMain, opened),
    movedDiff: changedPixels(inMain, await pagePixels(reader, 2)),
  };
}

function changedPixels(before: Uint32Array, after: Uint32Array): number {
  return before.filter((pixel, at) => pixel !== after[at]).length;
}

async function pagePixels(
  reader: PdfReader,
  pageIndex: number,
): Promise<Uint32Array> {
  const page = await within(
    `page ${pageIndex + 1} drawn`,
    reader.whenRendered(pageIndex),
  );
  const canvas = page!.div.querySelector("canvas")!;
  const { width, height } = canvas;
  const { data } = canvas.getContext("2d")!.getImageData(0, 0, width, height);
  return new Uint32Array(data.buffer);
}

export async function run(): Promise<ViewerReport> {
  installStyles();
  using engine = testEngine();
  return {
    textLayer: await textLayer(engine),
    layers: await layers(engine),
    rotated: await rotated(engine),
    pinch: await pinch(engine),
    posterPixels: await posterPixels(engine),
    rendered: await rendered(engine),
    causes: await causes(engine),
    reload: await reload(engine),
    shorter: await shorter(engine),
    deferred: await deferred(engine),
    redraw: await redraw(engine),
    popout: await popout(engine),
  };
}
