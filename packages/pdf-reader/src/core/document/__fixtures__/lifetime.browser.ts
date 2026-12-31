import type {
  PdfEngine,
  PdfReader,
  WholeDocumentSource,
} from "#/core/index.ts";
import type { PDFPageProxy } from "#/pdfjs.ts";
import type { FixturePdf } from "#test/fixtures.ts";

import { testHost } from "#test/host.ts";
import {
  answered,
  fixtureSource,
  frame,
  installStyles,
  mountFixture,
  nextEvent,
  onRender,
  pause,
  stateWhere,
  testEngine,
  until,
  within,
  press,
} from "#test/reader.ts";

export type WaiterEnd = "ready" | "failed" | "disposed" | "reloaded";

export interface WaiterReport {
  readonly ready: string;
  readonly rendered: string;
  readonly settled: string;
  readonly navigate: string;
}

export interface LifetimeReport {
  readonly waiters: Record<WaiterEnd, WaiterReport>;
  readonly load: {
    readonly outcome: string;
    readonly lookups: number;
    readonly ready: number;
  };
  readonly renderWait: { readonly answer: string };
  readonly records: readonly string[];
  readonly reload: readonly string[];
  readonly disposal: {
    readonly loaded: number;
    readonly ready: readonly number[];
    readonly closed: readonly number[];
  };
  readonly popup: {
    readonly linked: number;
    readonly reports: readonly string[];
  };
  readonly hiddenThumbnails: ThumbnailReport;
  readonly covered: CoverReport;
  readonly closedWhileCovered: {
    readonly open: number;
    readonly closed: number;
  };
}

interface CoverReport {
  readonly whileCovered: readonly string[];
  readonly firstDrawn: string | null;
  readonly pageIndex: number;
  readonly waitingAfterDraw: readonly string[];
  readonly observersAfterDraw: number;
}

interface ThumbnailReport {
  readonly tasks: readonly string[];
  readonly scales: readonly number[];
  readonly painted: number;
}

interface ReloadingSource extends WholeDocumentSource {
  readonly reloaded: Promise<void>;
  change(): void;
}

function reloadingSource(
  fixture: FixturePdf = "pdf-reader/chrome.pdf",
): ReloadingSource {
  const source = fixtureSource(fixture);
  const reloaded = Promise.withResolvers<void>();
  return {
    key: source.key,
    name: source.name,
    reloaded: reloaded.promise,
    read: (signal) => {
      if (source.reads === 0) return source.read(signal);
      reloaded.resolve();
      return new Promise<never>(() => {});
    },
    watch: (onChange) => source.watch!(onChange),
    change: () => source.change(),
  };
}

function pdfPoint(
  reader: PdfReader,
  pageIndex: number,
  point: readonly [number, number],
): [number, number] {
  const page = reader.pageAt(pageIndex)!;
  const [x = 0, y = 0] = page.viewport.convertToViewportPoint(
    point[0],
    point[1],
  ) as number[];
  const box = page.div.getBoundingClientRect();
  return [box.left + page.div.clientLeft + x, box.top + page.div.clientTop + y];
}

function press(reader: PdfReader, pageIndex: number): void {
  const [clientX, clientY] = pdfPoint(reader, pageIndex, [150, 604]);
  const target = document.elementFromPoint(clientX, clientY)!;
  for (const type of ["pointerdown", "pointerup"]) {
    target.dispatchEvent(
      new PointerEvent(type, { bubbles: true, clientX, clientY, button: 0 }),
    );
  }
}

function resized(element: HTMLElement): Promise<void> {
  const width = element.clientWidth;
  const { promise, resolve } = Promise.withResolvers<void>();
  const observer = new ResizeObserver(() => {
    if (element.clientWidth === width) return;
    observer.disconnect();
    resolve();
  });
  observer.observe(element);
  return promise;
}

async function waitersAt(
  engine: PdfEngine,
  end: WaiterEnd,
): Promise<WaiterReport> {
  const gate = Promise.withResolvers<void>();
  const reading = Promise.withResolvers<void>();
  const source = fixtureSource(
    end === "failed"
      ? "excerpt-rendering/corrupt.pdf"
      : "pdf-reader/navigation.pdf",
    { gate: gate.promise, onRead: () => reading.resolve() },
  );
  const mounted = mountFixture(engine, { source });
  try {
    const { reader } = mounted;
    const ready = answered(reader.whenReady(), (document) =>
      document === null ? "null" : "document",
    );
    const rendered = answered(reader.whenRendered(1), (page) =>
      page === null ? "null" : `page ${page.pageIndex}`,
    );
    const settled = answered(reader.settled(), () => "resolved");
    const navigate = answered(reader.navigate({ pageIndex: 1 }), String);
    await within("the first read", reading.promise);
    if (end === "disposed") mounted[Symbol.dispose]();
    if (end === "reloaded") source.change();
    gate.resolve();
    return {
      ready: await ready,
      rendered: await rendered,
      settled: await settled,
      navigate: await navigate,
    };
  } finally {
    mounted[Symbol.dispose]();
  }
}

async function loadAfterReload(
  engine: PdfEngine,
): Promise<LifetimeReport["load"]> {
  const source = reloadingSource("pdf-reader/navigation.pdf");
  using mounted = mountFixture(engine, { source });
  const { reader } = mounted;
  let ready = 0;
  let lookups = 0;
  reader.on("ready", () => {
    ready++;
  });
  const off = reader.on("document", ({ document }) => {
    if (!document) return;
    off();
    const { proxy } = document;
    const getDestination = proxy.getDestination.bind(proxy);
    proxy.getDestination = (id) => {
      lookups++;
      queueMicrotask(() => source.change());
      return getDestination(id);
    };
  });
  const outcome = await within(
    "the queued navigation",
    reader.navigate({ dest: "chapter-six" }),
  );
  await within("the reload", source.reloaded);
  return { outcome, lookups, ready };
}

async function renderWaitAfterReload(
  engine: PdfEngine,
): Promise<LifetimeReport["renderWait"]> {
  const source = reloadingSource("pdf-reader/navigation.pdf");
  using mounted = mountFixture(engine, { source });
  const { reader } = mounted;
  await within("ready", reader.whenReady());
  const wait = reader.whenRendered(7);
  source.change();
  const page = await within("the render wait", wait);
  return { answer: page === null ? "null" : `page ${page.pageIndex}` };
}

async function openAndClose(engine: PdfEngine): Promise<readonly string[]> {
  const records: string[] = [];
  const mounted = mountFixture(engine, {
    source: fixtureSource("pdf-reader/navigation.pdf"),
    host: {
      ...testHost(),
      log: ({ level, area, message }) => {
        if (area === "document") records.push(`${level} ${message}`);
      },
    },
  });
  await within("ready", mounted.reader.whenReady());
  mounted[Symbol.dispose]();
  return records;
}

async function readAfterRelease(engine: PdfEngine): Promise<readonly string[]> {
  const events: string[] = [];
  const source = fixtureSource("pdf-reader/navigation.pdf", {
    onRead: () => events.push("read"),
  });
  const closing = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  using mounted = mountFixture(
    {
      load: async (...args) => {
        const document = await engine.load(...args);
        return {
          ...document,
          [Symbol.asyncDispose]: async () => {
            closing.resolve();
            await release.promise;
            await document[Symbol.asyncDispose]();
            events.push("released");
          },
        };
      },
      [Symbol.dispose]: () => {},
    },
    { source },
  );
  await within("first open", mounted.reader.whenReady());
  source.change();
  await within("closing the first document", closing.promise);
  source.change();
  await frame();
  release.resolve();
  await within("the latest reload", mounted.reader.whenReady());
  return [...events];
}

async function disposalAfterReload(
  engine: PdfEngine,
): Promise<LifetimeReport["disposal"]> {
  const source = fixtureSource("pdf-reader/navigation.pdf");
  let loaded = 0;
  const disposed: number[] = [];
  const counted: PdfEngine = {
    load: async (...args) => {
      const document = await engine.load(...args);
      const id = ++loaded;
      if (id === 1) queueMicrotask(() => source.change());
      return {
        ...document,
        [Symbol.asyncDispose]: () => {
          disposed.push(id);
          return document[Symbol.asyncDispose]();
        },
      };
    },
    [Symbol.dispose]: () => {},
  };
  const mounted = mountFixture(counted, { source });
  await within("ready after the reload", mounted.reader.whenReady());
  const ready = [...disposed];
  mounted[Symbol.dispose]();
  return { loaded, ready, closed: disposed };
}

async function popupAfterReload(
  engine: PdfEngine,
): Promise<LifetimeReport["popup"]> {
  const source = fixtureSource("pdf-reader/chrome.pdf");
  const host = testHost("chrome.pdf");
  let links = 0;
  const link = host.link.bind(host);
  host.link = (...args) => {
    links++;
    return link(...args);
  };
  using mounted = mountFixture(engine, { source, host });
  const { reader } = mounted;
  await within("ready", reader.whenReady());
  await reader.navigate({ pageIndex: 1 });
  await within("page 1", reader.whenRendered(1));
  await within("settled", reader.settled());
  press(reader, 1);
  await until(
    "the popup",
    () =>
      reader.root.querySelector("[data-zpr-part='annotation-popup']") !== null,
  );
  reader.command("escape");
  const document = reader.document.get()!;
  const { textContent } = document;
  const closed = nextEvent(reader, "document", (event) => !event.document);
  document.textContent = (pageIndex) => {
    queueMicrotask(() => source.change());
    return closed.then(() => textContent(pageIndex));
  };
  const reopened = nextEvent(reader, "ready");
  const before = links;
  press(reader, 1);
  await within("the reload", reopened);
  await within("settled after the reload", reader.settled());
  return {
    linked: links - before,
    reports: host.reports.map((report) => report.phase),
  };
}

async function thumbnailStopped(
  engine: PdfEngine,
  stop: (reader: PdfReader, source: ReloadingSource) => void,
): Promise<ThumbnailReport> {
  const source = reloadingSource();
  using mounted = mountFixture(engine, { source });
  const { reader } = mounted;
  await within("ready", reader.whenReady());
  await within("settled", reader.settled());
  const wide = reader.state.get().scale;
  const fitted = stateWhere(reader, ({ scale }) => scale < wide);
  reader.set({ sidebar: { open: true, panel: "outline" } });
  await within("the fit to the open sidebar", fitted);
  await within("settled after the fit", reader.settled());
  await within(
    "page 2, which the main view renders ahead",
    reader.whenRendered(1),
  );
  const page = (await reader.document.get()!.page(0))!;
  const proto = Object.getPrototypeOf(page) as PDFPageProxy;
  const tasks: Promise<string>[] = [];
  const scales: number[] = [];
  let canvases: HTMLCanvasElement[] = [];
  using _rendering = onRender(proto, (task, parameters) => {
    scales.push(parameters.viewport.scale);
    tasks.push(
      Promise.race([
        task.promise.then(
          () => "done",
          (error: unknown) => (error as Error).name,
        ),
        pause(3000).then(() => "pending"),
      ]),
    );
    if (tasks.length === 1) {
      canvases = [
        ...reader.root.querySelectorAll<HTMLCanvasElement>(
          "[data-zpr-part='thumbnail'] canvas",
        ),
      ];
      queueMicrotask(() => stop(reader, source));
    }
  });
  reader.set({ sidebar: { panel: "thumbnails" } });
  await until("a thumbnail render", () => tasks.length > 0);
  const outcomes = await within("the thumbnail tasks", Promise.all(tasks));
  return {
    tasks: outcomes,
    scales,
    painted: canvases.filter((canvas) => canvas.hasAttribute("data-painted"))
      .length,
  };
}

function countObservers(): Disposable & { on(element: Element): number } {
  const Native = window.IntersectionObserver;
  const targets = new Map<IntersectionObserver, Element>();
  window.IntersectionObserver = class extends Native {
    override observe(target: Element): void {
      targets.set(this, target);
      super.observe(target);
    }
    override disconnect(): void {
      targets.delete(this);
      super.disconnect();
    }
  };
  return {
    on: (element) =>
      [...targets.values()].filter((target) => target === element).length,
    [Symbol.dispose]: () => {
      window.IntersectionObserver = Native;
    },
  };
}

function visibilityTold(element: HTMLElement): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  const observer = new IntersectionObserver(() => {
    observer.disconnect();
    requestAnimationFrame(() => resolve());
  });
  observer.observe(element);
  return promise;
}

/** The layout waits for page 1, and the reader opens at page 3, so `waiting` can come before the layout ends. */
async function coveredAtLayout(engine: PdfEngine) {
  const pageOne = Promise.withResolvers<void>();
  const layout = Promise.withResolvers<void>();
  const events: string[] = [];
  const mounted = mountFixture(
    {
      load: async (...args) => {
        const document = await engine.load(...args);
        const { proxy } = document;
        const getPage = proxy.getPage.bind(proxy);
        proxy.getPage = async (number) => {
          if (number === 1) {
            proxy.getPage = getPage;
            cover();
            layout.resolve();
            await pageOne.promise;
          }
          return getPage(number);
        };
        return document;
      },
      [Symbol.dispose]: () => {},
    },
    {
      source: fixtureSource("pdf-reader/navigation.pdf"),
      subpath: "#page=3",
    },
  );
  const { reader, element } = mounted;
  const cover = () => {
    element.style.display = "none";
  };
  reader.on("waiting", ({ pageIndex }) => events.push(`waiting ${pageIndex}`));
  reader.on("page-rendered", ({ page }) =>
    events.push(`drawn ${page.pageIndex}`),
  );
  await within("the layout", layout.promise);
  return {
    mounted,
    events,
    cover,
    show: () => {
      element.style.display = "";
    },
    layOut: () => pageOne.resolve(),
  };
}

async function coveredBeforeFirstDraw(engine: PdfEngine): Promise<CoverReport> {
  using observers = countObservers();
  const { mounted, events, cover, show, layOut } =
    await coveredAtLayout(engine);
  using _mounted = mounted;
  const { reader, element } = mounted;
  const waits = () => answered(nextEvent(reader, "waiting"), () => "waiting");
  await waits();
  show();
  await visibilityTold(element);
  const again = waits();
  cover();
  await again;
  const ready = reader.whenReady();
  layOut();
  await within("the layout under the cover", ready);
  const whileCovered = [...events];
  const drawn = nextEvent(reader, "page-rendered");
  show();
  await answered(drawn, () => "drawn");
  await within("settled", reader.settled());
  const observersAfterDraw = observers.on(reader.root);
  const beforeLastCover = events.length;
  cover();
  await visibilityTold(element);
  await frame();
  return {
    whileCovered,
    firstDrawn: events[whileCovered.length] ?? null,
    pageIndex: reader.state.get().pageIndex,
    waitingAfterDraw: events
      .slice(beforeLastCover)
      .filter((event) => event.startsWith("waiting")),
    observersAfterDraw,
  };
}

async function closedWhileCovered(
  engine: PdfEngine,
): Promise<LifetimeReport["closedWhileCovered"]> {
  using observers = countObservers();
  const { mounted } = await coveredAtLayout(engine);
  const { reader } = mounted;
  await answered(nextEvent(reader, "waiting"), () => "waiting");
  const open = observers.on(reader.root);
  mounted[Symbol.dispose]();
  await frame();
  return { open, closed: observers.on(reader.root) };
}

export async function run(): Promise<LifetimeReport> {
  installStyles();
  using engine = testEngine();
  return {
    waiters: {
      ready: await waitersAt(engine, "ready"),
      failed: await waitersAt(engine, "failed"),
      disposed: await waitersAt(engine, "disposed"),
      reloaded: await waitersAt(engine, "reloaded"),
    },
    load: await loadAfterReload(engine),
    renderWait: await renderWaitAfterReload(engine),
    records: await openAndClose(engine),
    reload: await readAfterRelease(engine),
    disposal: await disposalAfterReload(engine),
    popup: await popupAfterReload(engine),
    hiddenThumbnails: await thumbnailStopped(engine, (reader) =>
      reader.set({ sidebar: { panel: "outline" } }),
    ),
    covered: await coveredBeforeFirstDraw(engine),
    closedWhileCovered: await closedWhileCovered(engine),
  };
}
