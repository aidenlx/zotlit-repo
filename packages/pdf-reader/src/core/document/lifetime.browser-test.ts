import type {
  DocumentSource,
  PdfEngine,
  PdfReader,
  ReaderExtension,
} from "#/core/index.ts";
import type { PDFPageProxy } from "#/pdfjs.ts";
import type { FixturePdf } from "#test/fixtures.ts";

import { fixturePdf } from "#test/fixtures.ts";
import { testHost } from "#test/host.ts";
import {
  installStyles,
  mountFixture,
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
  readonly painted: number;
}

interface ReloadingSource extends DocumentSource {
  change(): void;
}

function reloadingSource(
  fixture: FixturePdf = "pdf-reader/chrome.pdf",
): ReloadingSource {
  const listeners = new Set<() => void>();
  const name = fixture.slice(fixture.lastIndexOf("/") + 1);
  let reads = 0;
  return {
    key: name,
    name,
    read: () =>
      reads++ === 0
        ? Promise.resolve(fixturePdf(fixture))
        : new Promise<never>(() => {}),
    watch: (onChange) => {
      listeners.add(onChange);
      return () => {
        listeners.delete(onChange);
      };
    },
    change: () => {
      for (const listener of listeners) listener();
    },
  };
}

interface GatedSource extends DocumentSource {
  change(): void;
  release(): void;
}

function gatedSource(fixture: FixturePdf): GatedSource {
  const listeners = new Set<() => void>();
  const name = fixture.slice(fixture.lastIndexOf("/") + 1);
  const gate = Promise.withResolvers<void>();
  return {
    key: name,
    name,
    read: async () => {
      await gate.promise;
      return fixturePdf(fixture);
    },
    watch: (onChange) => {
      listeners.add(onChange);
      return () => {
        listeners.delete(onChange);
      };
    },
    change: () => {
      for (const listener of listeners) listener();
    },
    release: () => gate.resolve(),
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

function answered<A>(
  promise: Promise<A>,
  describe: (value: A) => string,
): Promise<string> {
  return Promise.race([
    promise.then(describe, (error: unknown) =>
      error instanceof DOMException ? error.name : String(error),
    ),
    pause(5000).then(() => "pending"),
  ]);
}

async function waitersAt(
  engine: PdfEngine,
  end: WaiterEnd,
): Promise<WaiterReport> {
  const source = gatedSource(
    end === "failed"
      ? "excerpt-rendering/corrupt.pdf"
      : "pdf-reader/navigation.pdf",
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
    await pause(100);
    if (end === "disposed") mounted[Symbol.dispose]();
    if (end === "reloaded") source.change();
    source.release();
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
  await pause(300);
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

async function popupAfterReload(
  engine: PdfEngine,
): Promise<LifetimeReport["popup"]> {
  const source = reloadingSource();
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
  let reloaded = false;
  document.textContent = (pageIndex) => {
    reloaded = true;
    queueMicrotask(() => source.change());
    return pause(100).then(() => textContent(pageIndex));
  };
  const before = links;
  press(reader, 1);
  await until("the reload", () => reloaded);
  await pause(500);
  return {
    shown,
    linked: links - before,
    reports: host.reports.map((report) => report.phase),
  };
}

async function menuAfterReload(
  engine: PdfEngine,
): Promise<LifetimeReport["menu"]> {
  const source = reloadingSource();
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
  contextMenu(reader);
  source.change();
  await pause(500);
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
  await pause(300);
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
  reader.set({ sidebar: { open: true, panel: "outline" } });
  await within("settled", reader.settled());
  await pause(200);
  const page = (await reader.document.get()!.page(0))!;
  const proto = Object.getPrototypeOf(page) as PDFPageProxy;
  const render = Object.getOwnPropertyDescriptor(proto, "render")!;
  const tasks: Promise<string>[] = [];
  let canvases: HTMLCanvasElement[] = [];
  proto.render = function (this: PDFPageProxy, ...args) {
    const task = (render.value as PDFPageProxy["render"]).apply(this, args);
    task.onContinue = () => {};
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
    return task;
  };
  try {
    reader.set({ sidebar: { panel: "thumbnails" } });
    await until("a thumbnail render", () => tasks.length > 0);
    const outcomes = await within("the thumbnail tasks", Promise.all(tasks));
    await pause(300);
    return {
      tasks: outcomes,
      painted: canvases.filter((canvas) => canvas.hasAttribute("data-painted"))
        .length,
    };
  } finally {
    Object.defineProperty(proto, "render", render);
  }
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
