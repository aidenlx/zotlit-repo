import type { PdfEngine, PdfjsDataSource } from "#/core/index.ts";
import type { ImageReduction } from "#/pdfjs.ts";
import type { FixturePdf } from "#test/fixtures.ts";
import { Effect, Redacted, Schema } from "effect";

import { pdfjsOptionsFor } from "#/core/engine/engine.ts";
import { renderPage } from "#/core/engine/render.ts";
import { createPdfEngine, PdfLoadError } from "#/core/index.ts";
import { TEST_PLATFORM } from "#test/data.ts";
import { fixturePdf } from "#test/fixtures.ts";
import { buildPdf } from "#test/pdf.ts";
import { TEST_PDFJS_DATA } from "#test/pdfjs-data.ts";
import { observeFor } from "#test/reader.ts";

const isPdfLoadError = Schema.is(PdfLoadError);

export interface EngineReport {
  readonly fonts: { readonly a: string[]; readonly b: string[] };
  readonly jbig2: PixelCounts;
  readonly jpx: PixelCounts;
  readonly imageReduction: Readonly<
    Record<"android" | "ios" | "mac", ImageReduction>
  >;
  readonly damagedPicture: { readonly pdfjs: string; readonly dark: number };
  readonly failures: Readonly<Record<string, string>>;
  readonly failureRecords: readonly string[];
  readonly interrupted: Interrupted;
  readonly assets: Assets;
  readonly idleWorker: IdleWorker;
}

interface IdleWorker {
  readonly workersForQuickLoads: number;
  readonly stoppedWhileOpen: number;
  readonly stoppedOnClose: number;
  readonly stoppedWhenIdle: number;
  readonly workersAfterIdle: number;
  readonly loadAfterIdle: string;
}

interface Assets {
  readonly readsAtCreate: number;
  readonly readsAfterLoads: number;
  readonly concurrentFirstLoads: {
    readonly workers: number;
    readonly reads: number;
  };
}

function countedData(): PdfjsDataSource & { readonly reads: number } {
  let reads = 0;
  return {
    get reads() {
      return reads;
    },
    read: () => {
      reads++;
      return TEST_PDFJS_DATA.read();
    },
  };
}

interface Interrupted {
  readonly disposedDuringRead: string;
  readonly disposedDuringLoad: string;
  readonly abortedDuringLoad: string;
  readonly terminatedOnAbort: boolean;
  readonly loadAfterAbort: string;
  readonly currentAfterDispose: boolean;
}

interface PixelCounts {
  readonly width: number;
  readonly height: number;
  readonly dark: number;
  readonly gray: number;
  readonly white: number;
}

function source(name: FixturePdf) {
  return {
    key: name,
    name,
    read: async () => fixturePdf(name),
  };
}

function families(): Set<string> {
  return new Set(
    [...document.fonts].map((face) => face.family.replaceAll('"', "")),
  );
}

async function render(engine: PdfEngine, name: FixturePdf) {
  const loaded = await engine.load(source(name));
  const page = await loaded.page(0);
  if (!page) throw new Error(`${name} has no current page`);
  const viewport = page.getViewport({ scale: 1 });
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  await page.render({ canvas, viewport }).promise;
  return {
    canvas,
    [Symbol.asyncDispose]: () => loaded[Symbol.asyncDispose](),
  };
}

function count(canvas: HTMLCanvasElement): PixelCounts {
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas context unavailable");
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  let dark = 0;
  let gray = 0;
  let white = 0;
  for (let offset = 0; offset < data.length; offset += 4) {
    const value = data[offset]!;
    if (value < 64) dark++;
    else if (value > 112 && value < 144) gray++;
    else if (value > 240) white++;
  }
  return { width: canvas.width, height: canvas.height, dark, gray, white };
}

function damagedPicturePdf(): Uint8Array {
  const content =
    "0 0 100 100 re f q 100 0 0 100 100 100 cm /Picture Do Q";
  const jpeg = "not a JPEG";
  return buildPdf([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Resources << /XObject << /Picture 5 0 R >> >> >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    `<< /Type /XObject /Subtype /Image /Width 1200 /Height 1000 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n${jpeg}\nendstream`,
  ]);
}

async function damagedPicture(engine: PdfEngine) {
  await using loaded = await engine.load({
    key: "damaged-picture",
    name: "damaged-picture",
    read: async () => damagedPicturePdf(),
  });
  const page = (await loaded.page(0))!;
  const viewport = page.getViewport({ scale: 1 });
  const draw = () => {
    const canvas = document.createElement("canvas");
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    return { canvas, viewport };
  };
  const pdfjs = await page.render(draw()).promise.then(
    () => "drawn",
    (error: Error) => error.name,
  );
  const drawn = draw();
  await Effect.runPromise(renderPage(page, drawn));
  return { pdfjs, dark: count(drawn.canvas).dark };
}

async function outcome(load: Promise<unknown>): Promise<string> {
  const { promise: timeout, resolve } = Promise.withResolvers<string>();
  const timer = setTimeout(() => resolve("timeout"), 2000);
  try {
    return await Promise.race([
      load.then(
        () => "loaded",
        (error: unknown) =>
          isPdfLoadError(error) ? error.reason : String(error),
      ),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function failures(records: string[]): Promise<Record<string, string>> {
  using engine = createPdfEngine({
    idPrefix: "f",
    data: TEST_PDFJS_DATA,
    platform: TEST_PLATFORM,
    log: ({ level, message }) => {
      records.push(`${level} ${message}`);
    },
  });
  const aborted = new AbortController();
  const abortedLoad = engine.load(source("sandve-2013/sandve-2013.pdf"), {
    signal: aborted.signal,
  });
  aborted.abort();
  const result = {
    unreadable: await outcome(
      engine.load({
        key: "missing",
        name: "missing",
        read: async () => {
          throw new Error("missing");
        },
      }),
    ),
    invalid: await outcome(
      engine.load(source("excerpt-rendering/corrupt.pdf")),
    ),
    passwordRequired: await outcome(
      engine.load(source("excerpt-rendering/encrypted.pdf")),
    ),
    passwordIncorrect: await outcome(
      engine.load(source("excerpt-rendering/encrypted.pdf"), {
        password: Redacted.make("not the password"),
      }),
    ),
    aborted: await outcome(abortedLoad),
  };
  engine[Symbol.dispose]();
  return {
    ...result,
    afterDispose: await outcome(
      engine.load(source("sandve-2013/sandve-2013.pdf")),
    ),
  };
}

function watchPosts(onPost: (action: unknown) => void): Disposable {
  const original = globalThis.Worker;
  globalThis.Worker = class extends original {
    override postMessage(message: unknown, transfer?: unknown): void {
      super.postMessage(message, transfer as Transferable[]);
      if (
        typeof message === "object" &&
        message !== null &&
        "action" in message
      ) {
        onPost(message.action);
      }
    }
  };
  return {
    [Symbol.dispose]: () => {
      globalThis.Worker = original;
    },
  };
}

function countWorkers(): {
  readonly count: number;
  readonly terminated: number;
  nextTerminate(): Promise<void>;
} & Disposable {
  const original = globalThis.Worker;
  let terminate = Promise.withResolvers<void>();
  const counter = {
    count: 0,
    terminated: 0,
    nextTerminate: () => terminate.promise,
    [Symbol.dispose]: () => {
      globalThis.Worker = original;
    },
  };
  globalThis.Worker = class extends original {
    constructor(url: string | URL, options?: WorkerOptions) {
      super(url, options);
      counter.count++;
    }

    override terminate(): void {
      counter.terminated++;
      super.terminate();
      terminate.resolve();
      terminate = Promise.withResolvers();
    }
  };
  return counter;
}

async function idleWorker(): Promise<IdleWorker> {
  using workers = countWorkers();
  using engine = createPdfEngine({
    idPrefix: "i",
    data: TEST_PDFJS_DATA,
    platform: TEST_PLATFORM,
  });
  const name = "sandve-2013/sandve-2013.pdf";
  await (await engine.load(source(name)))[Symbol.asyncDispose]();
  await (await engine.load(source(name)))[Symbol.asyncDispose]();
  const workersForQuickLoads = workers.count;
  const large = { ...source(name), releaseWorkerOnClose: true };
  const held = await engine.load(source(name));
  await (await engine.load(large))[Symbol.asyncDispose]();
  await observeFor(
    1500,
    "the engine keeps its worker while a document is open",
  );
  const stoppedWhileOpen = workers.terminated;
  const terminated = workers.nextTerminate();
  await held[Symbol.asyncDispose]();
  await terminated;
  const stoppedWhenIdle = workers.terminated;
  const again = engine.load(large);
  const loadAfterIdle = await outcome(again);
  if (loadAfterIdle === "loaded") await (await again)[Symbol.asyncDispose]();
  return {
    workersForQuickLoads,
    stoppedWhileOpen,
    stoppedWhenIdle,
    stoppedOnClose: workers.terminated - stoppedWhenIdle,
    workersAfterIdle: workers.count,
    loadAfterIdle,
  };
}

async function concurrentFirstLoads() {
  const data = countedData();
  using engine = createPdfEngine({
    idPrefix: "w",
    data,
    platform: TEST_PLATFORM,
  });
  using workers = countWorkers();
  const loaded = await Promise.all([
    engine.load(source("sandve-2013/sandve-2013.pdf")),
    engine.load(source("sandve-2013/sandve-2013.pdf")),
  ]);
  for (const document of loaded) await document[Symbol.asyncDispose]();
  return { workers: workers.count, reads: data.reads };
}

async function disposedDuringRead(): Promise<string> {
  using engine = createPdfEngine({
    idPrefix: "r",
    data: TEST_PDFJS_DATA,
    platform: TEST_PLATFORM,
  });
  const reading = Promise.withResolvers<void>();
  const bytes = Promise.withResolvers<Uint8Array>();
  const load = engine.load({
    key: "deferred",
    name: "deferred",
    read: () => {
      reading.resolve();
      return bytes.promise;
    },
  });
  await reading.promise;
  engine[Symbol.dispose]();
  bytes.resolve(fixturePdf("sandve-2013/sandve-2013.pdf"));
  return await outcome(load);
}

async function disposedDuringLoad(): Promise<string> {
  using engine = createPdfEngine({
    idPrefix: "l",
    data: TEST_PDFJS_DATA,
    platform: TEST_PLATFORM,
  });
  using _posts = watchPosts((action) => {
    if (action === "Ready") queueMicrotask(() => engine[Symbol.dispose]());
  });
  return await outcome(engine.load(source("sandve-2013/sandve-2013.pdf")));
}

async function abortedDuringLoad() {
  using engine = createPdfEngine({
    idPrefix: "c",
    data: TEST_PDFJS_DATA,
    platform: TEST_PLATFORM,
  });
  const aborted = new AbortController();
  const actions: unknown[] = [];
  using _posts = watchPosts((action) => {
    actions.push(action);
    if (action === "Ready") queueMicrotask(() => aborted.abort());
  });
  const abortedDuringLoad = await outcome(
    engine.load(source("sandve-2013/sandve-2013.pdf"), {
      signal: aborted.signal,
    }),
  );
  const terminatedOnAbort = actions.includes("Terminate");
  const again = engine.load(source("sandve-2013/sandve-2013.pdf"));
  const loadAfterAbort = await outcome(again);
  if (loadAfterAbort === "loaded") await (await again)[Symbol.asyncDispose]();
  return { abortedDuringLoad, terminatedOnAbort, loadAfterAbort };
}

async function currentAfterDispose(): Promise<boolean> {
  using engine = createPdfEngine({
    idPrefix: "d",
    data: TEST_PDFJS_DATA,
    platform: TEST_PLATFORM,
  });
  const loaded = await engine.load(source("sandve-2013/sandve-2013.pdf"));
  engine[Symbol.dispose]();
  return loaded.current();
}

export async function run(): Promise<EngineReport> {
  const data = countedData();
  using a = createPdfEngine({
    idPrefix: "a",
    data,
    platform: TEST_PLATFORM,
  });
  using b = createPdfEngine({
    idPrefix: "b",
    data: TEST_PDFJS_DATA,
    platform: TEST_PLATFORM,
  });
  const readsAtCreate = data.reads;
  const before = families();
  await using _first = await render(a, "sandve-2013/sandve-2013.pdf");
  const afterA = families();
  await using _second = await render(b, "sandve-2013/sandve-2013.pdf");
  const afterB = families();
  const fonts = {
    a: [...afterA].filter((family) => !before.has(family)),
    b: [...afterB].filter((family) => !afterA.has(family)),
  };
  await using jbig2 = await render(a, "pdf-reader/jbig2.pdf");
  await using jpx = await render(b, "pdf-reader/jpx.pdf");
  const mac = { ...TEST_PLATFORM, isLinux: false, isMacOS: true };
  const failureRecords: string[] = [];
  return {
    fonts,
    jbig2: count(jbig2.canvas),
    jpx: count(jpx.canvas),
    imageReduction: {
      android: pdfjsOptionsFor({ ...TEST_PLATFORM, isAndroidApp: true })
        .imageReduction,
      ios: pdfjsOptionsFor({ ...mac, isIosApp: true }).imageReduction,
      mac: pdfjsOptionsFor(mac).imageReduction,
    },
    damagedPicture: await damagedPicture(a),
    failures: await failures(failureRecords),
    failureRecords,
    interrupted: {
      disposedDuringRead: await disposedDuringRead(),
      disposedDuringLoad: await disposedDuringLoad(),
      ...(await abortedDuringLoad()),
      currentAfterDispose: await currentAfterDispose(),
    },
    assets: {
      readsAtCreate,
      readsAfterLoads: data.reads,
      concurrentFirstLoads: await concurrentFirstLoads(),
    },
    idleWorker: await idleWorker(),
  };
}
