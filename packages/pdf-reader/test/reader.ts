import type {
  DocumentSource,
  LiveExtensions,
  MountOptions,
  PdfEngine,
  PdfReader,
  ReaderEvents,
  ReaderState,
  ReaderZoom,
  WholeDocumentSource,
} from "#/core/index.ts";
import type { PDFPageProxy } from "#/pdfjs.ts";
import type { FixturePdf } from "#test/fixtures.ts";
import type { TestHost } from "#test/host.ts";

import { createPdfEngine, mountExtensible } from "#/core/index.ts";
import { clientFrame } from "#/core/viewer/client-frame.ts";
import { TEST_PLATFORM } from "#test/data.ts";
import { fixturePdf } from "#test/fixtures.ts";
import { testHost } from "#test/host.ts";
import { TEST_PDFJS_DATA } from "#test/pdfjs-data.ts";

export type { TestWindow } from "@zotlit/electron-renderer";

const readerCss = Object.values(
  import.meta.glob<string>("../src/generated/styles.css", {
    eager: true,
    query: "?raw",
    import: "default",
  }),
).join("\n");

export function installStyles(): void {
  const style = document.createElement("style");
  style.textContent = readerCss;
  document.head.append(style);
}

/** Obsidian takes the outline of each focused element, and its styles have no layer. */
export function addObsidianFocusRule(): void {
  const style = document.createElement("style");
  style.textContent = ":focus { outline: none; }";
  document.head.append(style);
}

export function addStyle(element: HTMLElement, declarations: string): void {
  element.style.cssText += declarations;
}

export async function importSource<T>(source: string): Promise<T> {
  const url = URL.createObjectURL(
    new Blob([source], { type: "text/javascript" }),
  );
  return (await import(url)) as T;
}

export function testEngine(idPrefix = "t"): PdfEngine {
  return createPdfEngine({
    idPrefix,
    platform: TEST_PLATFORM,
    data: TEST_PDFJS_DATA,
  });
}

export async function forkItems(
  reader: PdfReader,
  pageIndex: number,
): Promise<readonly string[]> {
  const page = await reader.document.get()!.page(pageIndex);
  const content = await page!.getTextContent({
    includeMarkedContent: true,
    disableNormalization: true,
  });
  return content.items.flatMap((item) =>
    "str" in item && item.str !== undefined ? [item.str] : [],
  );
}

export interface TestSource extends WholeDocumentSource {
  readonly reads: number;
  change(): void;
}

export function fixtureSource(
  name: FixturePdf,
  options: { readonly gate?: Promise<void>; readonly onRead?: () => void } = {},
): TestSource {
  const listeners = new Set<() => void>();
  let reads = 0;
  return {
    key: name,
    name,
    get reads() {
      return reads;
    },
    read: async () => {
      reads++;
      options.onRead?.();
      await options.gate;
      return fixturePdf(name);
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
  };
}

export interface Mounted extends Disposable {
  readonly reader: PdfReader;
  readonly extensions: LiveExtensions<null>;
  readonly host: TestHost;
  readonly element: HTMLElement;
}

export function mountFixture(
  engine: PdfEngine,
  options: Partial<MountOptions<null>> & {
    readonly source: DocumentSource;
    readonly host?: TestHost;
  },
): Mounted {
  const element = document.createElement("div");
  element.style.cssText = "position: relative; width: 760px; height: 540px;";
  document.body.append(element);
  const host = options.host ?? testHost();
  const { reader, extensions } = mountExtensible(element, {
    engine,
    host,
    hostContext: null,
    kind: "view",
    ...options,
  });
  return {
    reader,
    extensions,
    host,
    element,
    [Symbol.dispose]: () => {
      reader[Symbol.dispose]();
      element.remove();
    },
  };
}

export interface OtherWindow extends Disposable {
  readonly document: Document;
}

export function openWindow(): OtherWindow {
  const frame = document.createElement("iframe");
  addStyle(frame, "width: 800px; height: 600px; border: 0;");
  document.body.append(frame);
  const frameDocument = frame.contentDocument!;
  for (const style of document.head.querySelectorAll("style")) {
    frameDocument.head.append(frameDocument.importNode(style, true));
  }
  return {
    document: frameDocument,
    [Symbol.dispose]: () => frame.remove(),
  };
}

export function nextEvent<K extends keyof ReaderEvents>(
  reader: PdfReader,
  event: K,
  accept: (payload: Parameters<ReaderEvents[K]>[0]) => boolean = () => true,
): Promise<Parameters<ReaderEvents[K]>[0]> {
  const { promise, resolve } =
    Promise.withResolvers<Parameters<ReaderEvents[K]>[0]>();
  const off = reader.on(event, (payload: Parameters<ReaderEvents[K]>[0]) => {
    if (!accept(payload)) return;
    off();
    resolve(payload);
  });
  return promise;
}

export function frame(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  requestAnimationFrame(() => resolve());
  return promise;
}

/** Preact runs the effects of a change in a task after the next frame. */
export async function effectsRun(): Promise<void> {
  await frame();
  await frame();
  await pause(0);
}

export async function until(
  label: string,
  check: () => boolean,
  frames = 600,
): Promise<void> {
  for (let count = 0; !check(); count++) {
    if (count === frames)
      throw new Error(`${label} did not hold within ${frames} frames`);
    await frame();
  }
}

export function pause(milliseconds: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, milliseconds);
  return promise;
}

export async function observeFor(
  milliseconds: number,
  reason: string,
): Promise<void> {
  const start = performance.now();
  await pause(milliseconds);
  performance.measure(reason, { start, duration: milliseconds });
}

/** pdf.js handles a scroll in the frame its scroll listener asks for; this later listener asks for the same frame, so it resolves after pdf.js. */
export function scrollHandled(container: HTMLElement): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  container.addEventListener(
    "scroll",
    () => requestAnimationFrame(() => resolve()),
    { once: true },
  );
  return promise;
}

export function answered<A>(
  promise: Promise<A>,
  describe: (value: A) => string = String,
): Promise<string> {
  return Promise.race([
    promise.then(describe, (error: unknown) =>
      error instanceof DOMException ? error.name : String(error),
    ),
    pause(5000).then(() => "pending"),
  ]);
}

export function onRender(
  proto: PDFPageProxy,
  seen: (
    task: ReturnType<PDFPageProxy["render"]>,
    parameters: Parameters<PDFPageProxy["render"]>[0],
  ) => void,
): Disposable {
  const render = Object.getOwnPropertyDescriptor(proto, "render")!;
  proto.render = function (this: PDFPageProxy, ...args) {
    const task = (render.value as PDFPageProxy["render"]).apply(this, args);
    task.onContinue = () => {};
    seen(task, args[0]);
    return task;
  };
  return {
    [Symbol.dispose]: () => Object.defineProperty(proto, "render", render),
  };
}

export async function within<A>(
  label: string,
  promise: Promise<A>,
  milliseconds = 10_000,
): Promise<A> {
  const { promise: timeout, reject } = Promise.withResolvers<never>();
  const timer = setTimeout(
    () => reject(new Error(`${label} did not finish in ${milliseconds} ms`)),
    milliseconds,
  );
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export function stateWhere(
  reader: PdfReader,
  accept: (state: ReaderState) => boolean,
): Promise<ReaderState> {
  const now = reader.state.get();
  if (accept(now)) return Promise.resolve(now);
  const { promise, resolve } = Promise.withResolvers<ReaderState>();
  const off = reader.state.subscribe((state) => {
    if (!accept(state)) return;
    off();
    resolve(state);
  });
  return promise;
}

export function topEdge(reader: PdfReader, pageIndex: number): number {
  const page = reader.pageAt(pageIndex)!;
  const box = page.div.getBoundingClientRect();
  const edge = reader.container.getBoundingClientRect().top;
  const [, y = 0] = page.viewport.convertToPdfPoint(
    0,
    edge - box.top - page.div.clientTop,
  ) as number[];
  return y;
}

export interface ShownPlace {
  readonly pageIndex: number;
  readonly zoom: ReaderZoom;
  readonly top: number;
  readonly pageTop: number;
}

export function placeOf(reader: PdfReader): ShownPlace {
  const { pageIndex, zoom } = reader.state.get();
  const [, pageTop = 0] = reader
    .pageAt(pageIndex)!
    .viewport.convertToPdfPoint(0, 0) as number[];
  return { pageIndex, zoom, top: topEdge(reader, pageIndex), pageTop };
}

export const pagesOf = ({ container }: PdfReader): HTMLElement =>
  container.querySelector<HTMLElement>(".pdfViewer")!;

export function part<E extends Element = HTMLElement>(
  reader: PdfReader,
  name: string,
): E {
  const element = reader.root.querySelector<E>(`[data-zpr-part="${name}"]`);
  if (!element) throw new Error(`The reader has no ${name} part`);
  return element;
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
  const frame = clientFrame(page.div);
  return [frame.clientX(x), frame.clientY(y)];
}

export function press(reader: PdfReader, pageIndex: number): void {
  const [clientX, clientY] = pdfPoint(reader, pageIndex, [150, 604]);
  const target = document.elementFromPoint(clientX, clientY)!;
  for (const type of ["pointerdown", "pointerup"]) {
    target.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX,
        clientY,
        button: 0,
      }),
    );
  }
}
