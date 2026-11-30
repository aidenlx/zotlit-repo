import type {
  DocumentSource,
  PdfEngine,
  PdfReader,
  ReaderExtension,
} from "#/core/index.ts";
import type { PDFPageProxy } from "#/pdfjs.ts";

import { fixturePdf } from "#test/fixtures.ts";
import { testHost } from "#test/host.ts";
import {
  installStyles,
  mountFixture,
  pause,
  testEngine,
  within,
} from "#test/reader.ts";

export interface LifetimeReport {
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

function reloadingSource(): ReloadingSource {
  const listeners = new Set<() => void>();
  let reads = 0;
  return {
    key: "chrome.pdf",
    name: "chrome.pdf",
    read: () =>
      reads++ === 0
        ? Promise.resolve(fixturePdf("pdf-reader/chrome.pdf"))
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
