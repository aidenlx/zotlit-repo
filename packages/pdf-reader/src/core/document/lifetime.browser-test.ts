import type {
  PdfEngine,
  PdfReader,
  ReaderExtension,
  WholeDocumentSource,
} from "#/core/index.ts";
import type { PDFPageProxy } from "#/pdfjs.ts";
import type { FixturePdf } from "#test/fixtures.ts";

import { testHost } from "#test/host.ts";
import {
  answered,
  fixtureSource,
  installStyles,
  mountFixture,
  nextEvent,
  observeFor,
  onRender,
  pause,
  testEngine,
  within,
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
    readonly shown: boolean;
    readonly linked: number;
    readonly reports: readonly string[];
  };
  readonly menu: {
    readonly before: number;
    readonly after: number;
    readonly reports: readonly string[];
  };
  readonly outline: { readonly items: number; readonly rows: number };
  readonly thumbnail: {
    readonly reloaded: ThumbnailReport;
    readonly hidden: ThumbnailReport;
  };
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

function frame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

async function until(label: string, check: () => boolean): Promise<void> {
  const deadline = performance.now() + 10_000;
  while (!check()) {
    if (performance.now() > deadline) throw new Error(`${label} timed out`);
    await frame();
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

function contextMenu(reader: PdfReader): void {
  const { div } = reader.pageAt(0)!;
  const box = div.getBoundingClientRect();
  div.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      clientX: box.left + 20,
      clientY: box.top + 20,
      button: 2,
    }),
  );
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
  const popup = () =>
    reader.root.querySelector("[data-zpr-part='annotation-popup']") !== null;
  await within("ready", reader.whenReady());
  await reader.navigate({ pageIndex: 1 });
  await within("page 1", reader.whenRendered(1));
  await within("settled", reader.settled());
  press(reader, 1);
  await until("the popup", popup);
  const shown = popup();
  reader.command("escape");
  const document = reader.document.get()!;
  const textContent = document.textContent.bind(document);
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
    shown,
    linked: links - before,
    reports: host.reports.map((report) => report.phase),
  };
}

async function menuAfterReload(
  engine: PdfEngine,
): Promise<LifetimeReport["menu"]> {
  const source = fixtureSource("pdf-reader/chrome.pdf");
  const host = testHost("chrome.pdf");
  const probe: ReaderExtension<null> = {
    id: "probe",
    contextMenu: () => [{ id: "probe", title: "Probe", run: () => {} }],
  };
  using mounted = mountFixture(engine, { source, host, extensions: [probe] });
  const { reader } = mounted;
  await within("ready", reader.whenReady());
  await within("settled", reader.settled());
  contextMenu(reader);
  await until("the first menu", () => host.menus.length > 0);
  const before = host.menus.length;
  const reopened = nextEvent(reader, "ready");
  contextMenu(reader);
  source.change();
  await within("the reload", reopened);
  await within("settled after the reload", reader.settled());
  return {
    before,
    after: host.menus.length,
    reports: host.reports.map((report) => report.phase),
  };
}

async function outlineAfterReload(
  engine: PdfEngine,
): Promise<LifetimeReport["outline"]> {
  const source = reloadingSource();
  using mounted = mountFixture(engine, { source });
  const { reader } = mounted;
  reader.set({ sidebar: { open: true, panel: "outline" } });
  const { promise: probed, resolve } = Promise.withResolvers<number>();
  const off = reader.on("document", ({ document }) => {
    if (!document) return;
    off();
    const probe = document.proxy.getOutline();
    source.change();
    probe.then(
      (items) => resolve(items?.length ?? 0),
      () => resolve(0),
    );
  });
  const items = await within("the outline probe", probed);
  await observeFor(
    300,
    "the outline load that the reload stopped shows no row",
  );
  return {
    items,
    rows: reader.root.querySelectorAll("[data-zpr-part='outline-item']").length,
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
  const fitted = resized(reader.container);
  reader.set({ sidebar: { open: true, panel: "outline" } });
  await within("settled", reader.settled());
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
    menu: await menuAfterReload(engine),
    outline: await outlineAfterReload(engine),
    thumbnail: {
      reloaded: await thumbnailStopped(engine, (_reader, source) =>
        source.change(),
      ),
      hidden: await thumbnailStopped(engine, (reader) =>
        reader.set({ sidebar: { panel: "outline" } }),
      ),
    },
  };
}
