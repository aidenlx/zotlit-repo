import type { PdfEngine, PdfReader } from "#/core/index.ts";
import type { PDFPageProxy } from "#/pdfjs.ts";
import type { FixturePdf } from "#test/fixtures.ts";
import type { TestHost } from "#test/host.ts";
import libSource from "@obsidian-pdfjs/pdf.min.mjs?raw";
import workerSource from "@obsidian-pdfjs/pdf.worker.min.mjs?raw";

import { regex } from "@zotlit/config/regex";

import { inlineBytes } from "#test/data.ts";
import { fixturePdf } from "#test/fixtures.ts";
import { testHost } from "#test/host.ts";
import { pagesPdf } from "#test/pdf.ts";
import {
  fixtureSource,
  forkItems,
  frame,
  importSource,
  installStyles,
  mountFixture,
  stateWhere,
  testEngine,
  until,
  within,
} from "#test/reader.ts";

type Range = readonly [number, number, number, number];

const cmaps = import.meta.glob<string>("@obsidian-pdfjs/cmaps/*.bcmap", {
  eager: true,
  query: "?inline",
  import: "default",
});
const fonts = import.meta.glob<string>(
  "@obsidian-pdfjs/standard_fonts/*.{pfb,ttf}",
  { eager: true, query: "?inline", import: "default" },
);

const SPACES = regex("\\s", "g");
const SELECTION = regex(
  "#page=\\d+(?:&exact=.+)?&selection=(?<range>[\\d,]+)\\|",
);
const LARGE = 400 * 1024 * 1024;

function fileOf(files: Readonly<Record<string, string>>, name: string) {
  const file = Object.entries(files).find(([path]) =>
    path.endsWith(`/${name}`),
  );
  if (!file) throw new Error(`Obsidian has no PDF.js file ${name}`);
  return inlineBytes(file[1]);
}

class ObsidianCMaps {
  async fetch({ name }: { readonly name: string }) {
    return { cMapData: fileOf(cmaps, `${name}.bcmap`), isCompressed: true };
  }
}

class ObsidianFonts {
  async fetch({ filename }: { readonly filename: string }) {
    return fileOf(fonts, filename);
  }
}

interface ObsidianPdfJs {
  readonly version: string;
  readonly GlobalWorkerOptions: { workerSrc: string };
  getDocument(parameters: Readonly<Record<string, unknown>>): {
    readonly promise: Promise<{
      getPage(pageNumber: number): Promise<{
        getTextContent(options: {
          readonly includeMarkedContent: boolean;
          readonly disableNormalization: boolean;
        }): Promise<{ readonly items: readonly { readonly str?: string }[] }>;
      }>;
    }>;
    destroy(): Promise<void>;
  };
}

let library: Promise<ObsidianPdfJs> | null = null;

function obsidianPdfJs(): Promise<ObsidianPdfJs> {
  library ??= (async () => {
    const loaded = await importSource<ObsidianPdfJs>(libSource);
    loaded.GlobalWorkerOptions.workerSrc = URL.createObjectURL(
      new Blob([workerSource], { type: "text/javascript" }),
    );
    return loaded;
  })();
  return library;
}

async function obsidianItems(
  name: FixturePdf,
  pageIndex: number,
): Promise<readonly string[]> {
  const pdfjs = await obsidianPdfJs();
  const task = pdfjs.getDocument({
    data: fixturePdf(name),
    isEvalSupported: false,
    enableXfa: true,
    CMapReaderFactory: ObsidianCMaps,
    StandardFontDataFactory: ObsidianFonts,
  });
  try {
    const page = await (await task.promise).getPage(pageIndex + 1);
    const content = await page.getTextContent({
      includeMarkedContent: true,
      disableNormalization: true,
    });
    return content.items.flatMap((item) =>
      item.str === undefined ? [] : [item.str],
    );
  } finally {
    await task.destroy();
  }
}

interface Counted extends PdfEngine {
  readonly loads: number;
}

function counted(engine: PdfEngine): Counted {
  let loads = 0;
  return {
    get loads() {
      return loads;
    },
    load: (...args) => {
      loads++;
      return engine.load(...args);
    },
    [Symbol.dispose]: () => {},
  };
}

function stripped(text: string): string {
  return text.replaceAll(SPACES, "");
}

function slice(items: readonly string[], range: Range): string {
  const [startItem, startOffset, endItem, endOffset] = range;
  let text = "";
  for (let index = startItem; index <= endItem; index++) {
    const item = items[index] ?? "";
    const start = index === startItem ? startOffset : 0;
    const end = index === endItem ? endOffset : item.length;
    text += item.slice(start, end);
  }
  return text;
}

function samples(items: readonly string[], count: number, seed: number) {
  let state = seed;
  const next = () => (state = (state * 1_103_515_245 + 12_345) >>> 0) / 2 ** 32;
  const points: [number, number][] = [];
  items.forEach((item, index) => {
    for (let offset = 0; offset <= item.length; offset++) {
      if (item.length > 0) points.push([index, offset]);
    }
  });
  const ranges: Range[] = [];
  while (ranges.length < count) {
    const first = points[Math.floor(next() * points.length)]!;
    const span = Math.floor(next() * 120) + 1;
    const second =
      points[Math.min(points.length - 1, points.indexOf(first) + span)]!;
    const range: Range = [...first, ...second];
    if (stripped(slice(items, range))) ranges.push(range);
  }
  return ranges;
}

function marked(reader: PdfReader, pageIndex: number): string {
  return [
    ...reader
      .pageAt(pageIndex)!
      .div.querySelectorAll('[data-zpr-highlight="text"]'),
  ]
    .map((mark) => mark.textContent)
    .join("");
}

async function land(reader: PdfReader, subpath: string): Promise<void> {
  await within(`navigate ${subpath}`, reader.navigate(subpath));
  await within(`settled after ${subpath}`, reader.settled());
}

export interface ReadReport {
  readonly obsidianItems: number;
  readonly forkItems: number;
  readonly selections: number;
  readonly matched: number;
  readonly identityWrong: number;
  readonly opens: number;
  readonly sourceReads: number;
  readonly misses: readonly {
    readonly range: Range;
    readonly expected: string;
    readonly marked: string;
  }[];
}

interface Sampled {
  readonly name: FixturePdf;
  readonly pageIndex: number;
  readonly count: number;
}

async function readDirection(
  engine: PdfEngine,
  { name, pageIndex, count }: Sampled,
): Promise<ReadReport> {
  const opened = counted(engine);
  const source = fixtureSource(name);
  using mounted = mountFixture(opened, { source, host: testHost(name) });
  const { reader } = mounted;
  await within("ready", reader.whenReady());
  await within("settled", reader.settled());
  const legacy = await obsidianItems(name, pageIndex);
  const fork = await forkItems(reader, pageIndex);
  let matched = 0;
  let identityWrong = 0;
  const misses: ReadReport["misses"][number][] = [];
  for (const range of samples(legacy, count, pageIndex + 7)) {
    await land(reader, `#page=${pageIndex + 1}&selection=${range.join(",")}`);
    const expected = stripped(slice(legacy, range));
    const shown = stripped(marked(reader, pageIndex));
    if (shown === expected) matched++;
    else misses.push({ range, expected, marked: shown });
    if (stripped(slice(fork, range)) !== expected) identityWrong++;
  }
  return {
    obsidianItems: legacy.length,
    forkItems: fork.length,
    selections: count,
    matched,
    identityWrong,
    opens: opened.loads,
    sourceReads: source.reads,
    misses: misses.slice(0, 3),
  };
}

function textSpans(reader: PdfReader, pageIndex: number): HTMLElement[] {
  return [
    ...(reader
      .pageAt(pageIndex)
      ?.textLayer?.querySelectorAll<HTMLElement>("span:not(.markedContent)") ??
      []),
  ].filter((span) => span.dataset.zprHighlight === undefined);
}

interface Opened {
  readonly host: TestHost;
  readonly reader: PdfReader;
  readonly fork: readonly string[];
  readonly pageIndex: number;
}

async function menuOn(
  { host, reader, fork, pageIndex }: Opened,
  range: Range,
): Promise<{ readonly selected: string; readonly items: readonly string[] }> {
  const spans = textSpans(reader, pageIndex);
  const shown = fork.flatMap((item, index) => (item ? [index] : []));
  if (spans.length !== shown.length) {
    throw new Error(`${spans.length} text spans for ${shown.length} items`);
  }
  const spanOf = (index: number) => spans[shown.indexOf(index)]!;
  const start = spanOf(range[0]);
  const domRange = document.createRange();
  domRange.setStart(start.firstChild!, range[1]);
  domRange.setEnd(spanOf(range[2]).firstChild!, range[3]);
  const selection = document.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(domRange);
  const selected = selection.toString();
  const before = host.menus.length;
  const box = start.getBoundingClientRect();
  start.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      clientX: box.left + 1,
      clientY: box.top + box.height / 2,
      button: 2,
    }),
  );
  await until("the text menu", () => host.menus.length > before);
  selection.removeAllRanges();
  const menu = host.menus.at(-1)!;
  for (const item of menu) {
    if (item.id === "copy-selection-link" || item.id === "copy-as-quote") {
      item.run();
    }
  }
  await frame();
  return {
    selected,
    items: menu.map((item) => item.id),
  };
}

export interface WriteReport {
  readonly selections: number;
  readonly sameText: number;
  readonly differentIndexes: number;
  readonly quotesWithLink: number;
  readonly relanded: number;
  readonly opens: number;
}

async function writeDirection(
  engine: PdfEngine,
  { name, pageIndex, count }: Sampled,
): Promise<WriteReport> {
  const opened = counted(engine);
  const host = Object.assign(testHost(name), { linksPosition: true });
  using mounted = mountFixture(opened, { source: fixtureSource(name), host });
  const { reader } = mounted;
  await within("ready", reader.whenReady());
  await reader.navigate({ pageIndex });
  await within("rendered", reader.whenRendered(pageIndex));
  await within("settled", reader.settled());
  const legacy = await obsidianItems(name, pageIndex);
  const fork = await forkItems(reader, pageIndex);
  let sameText = 0;
  let differentIndexes = 0;
  let quotesWithLink = 0;
  let relanded = 0;
  for (const range of samples(fork, count, pageIndex + 13)) {
    const copied = host.copied.length;
    const { selected } = await menuOn({ host, reader, fork, pageIndex }, range);
    const [quote = "", link = ""] = host.copied.slice(copied);
    const written = SELECTION.exec(link)?.groups.range;
    if (!written) continue;
    const [startItem = 0, startOffset = 0, endItem = 0, endOffset = 0] = written
      .split(",")
      .map(Number);
    const indexes: Range = [startItem, startOffset, endItem, endOffset];
    if (stripped(slice(legacy, indexes)) === stripped(selected)) sameText++;
    if (indexes.join(",") !== range.join(",")) differentIndexes++;
    if (quote.includes(link.replace(/\|.*/, ""))) quotesWithLink++;
    await land(reader, `#page=${pageIndex + 1}&selection=${written}`);
    if (stripped(marked(reader, pageIndex)) === stripped(selected)) relanded++;
    reader.command("escape");
  }
  return {
    selections: count,
    sameText,
    differentIndexes,
    quotesWithLink,
    relanded,
    opens: opened.loads,
  };
}

interface PageOnly {
  readonly marks: string;
  readonly items: readonly string[];
  readonly copied: readonly string[];
  readonly reports: readonly string[];
}

export interface FallbackReport {
  readonly outOfRange: { readonly marks: string; readonly opens: number };
  readonly otherText: PageOnly;
  readonly unreadable: PageOnly;
}

function redirectReadsWithoutChars(
  proto: PDFPageProxy,
  read: () => ReturnType<PDFPageProxy["getTextContent"]>,
): Disposable {
  const original = Object.getOwnPropertyDescriptor(proto, "getTextContent")!;
  const own = original.value as PDFPageProxy["getTextContent"];
  proto.getTextContent = function (this: PDFPageProxy, options) {
    const readsChars = options?.includeChars === true;
    return readsChars ? own.call(this, options) : read();
  };
  return {
    [Symbol.dispose]: () =>
      Object.defineProperty(proto, "getTextContent", original),
  };
}

async function pageOnly(
  engine: PdfEngine,
  read: () => ReturnType<PDFPageProxy["getTextContent"]>,
): Promise<PageOnly> {
  const host = Object.assign(testHost("pdf-reader/mock-form.pdf"), {
    linksPosition: true,
  });
  using mounted = mountFixture(engine, {
    source: fixtureSource("pdf-reader/mock-form.pdf"),
    host,
  });
  const { reader } = mounted;
  await within("ready", reader.whenReady());
  await within("settled", reader.settled());
  const fork = await forkItems(reader, 0);
  const page = await reader.document.get()!.page(0);
  using _text = redirectReadsWithoutChars(
    Object.getPrototypeOf(page) as PDFPageProxy,
    read,
  );
  const [range] = samples(fork, 1, 3);
  await land(reader, `#page=1&selection=${range!.join(",")}`);
  const marks = marked(reader, 0);
  const copied = host.copied.length;
  const { items } = await menuOn({ host, reader, fork, pageIndex: 0 }, range!);
  return {
    marks,
    items,
    copied: host.copied.slice(copied),
    reports: host.reports.map(({ phase }) => phase),
  };
}

async function fallbacks(engine: PdfEngine): Promise<FallbackReport> {
  const name: FixturePdf = "pdf-reader/mock-form.pdf";
  let outOfRange: FallbackReport["outOfRange"];
  {
    const opened = counted(engine);
    using mounted = mountFixture(opened, {
      source: fixtureSource(name),
      host: testHost(name),
    });
    await within("ready", mounted.reader.whenReady());
    await land(mounted.reader, "#page=1&selection=9999,0,9999,4");
    outOfRange = { marks: marked(mounted.reader, 0), opens: opened.loads };
  }
  return {
    outOfRange,
    otherText: await pageOnly(engine, async () => ({
      items: [
        {
          str: "Text that is not on this page.",
          dir: "ltr",
          transform: [1, 0, 0, 1, 0, 0],
          width: 1,
          height: 1,
          fontName: "",
          hasEOL: false,
        },
      ],
      styles: {},
      lang: null,
    })),
    unreadable: await pageOnly(engine, () =>
      Promise.reject(new Error("The page has no readable text")),
    ),
  };
}

export interface LifecycleReport {
  readonly relanded: readonly boolean[];
  readonly opens: number;
  readonly sourceReads: number;
  readonly reports: readonly string[];
}

async function lifecycle(engine: PdfEngine): Promise<LifecycleReport> {
  const name: FixturePdf = "pdf-reader/mock-form.pdf";
  const opened = counted(engine);
  const source = fixtureSource(name);
  const host = testHost(name);
  const legacy = await obsidianItems(name, 0);
  const [range] = samples(legacy, 1, 5);
  const link = `#page=1&selection=${range!.join(",")}`;
  const expected = stripped(slice(legacy, range!));
  const relanded: boolean[] = [];
  using mounted = mountFixture(opened, { source, host });
  const { reader } = mounted;
  await within("ready", reader.whenReady());
  await land(reader, link);
  relanded.push(stripped(marked(reader, 0)) === expected);
  source.change();
  await within(
    "the reloaded document",
    stateWhere(reader, ({ status }) => status === "ready"),
  );
  await within("ready again", reader.whenReady());
  await land(reader, link);
  relanded.push(stripped(marked(reader, 0)) === expected);
  return {
    relanded,
    opens: opened.loads,
    sourceReads: source.reads,
    reports: host.reports.map(({ phase }) => phase),
  };
}

async function largeSelection(engine: PdfEngine) {
  const raw = new TextDecoder().decode(pagesPdf(2));
  const xref = raw.indexOf("xref\n");
  const head = new TextEncoder().encode(raw.slice(0, xref));
  const tail = new TextEncoder().encode(
    raw.slice(xref).replace(`startxref\n${xref}`, `startxref\n${LARGE}`),
  );
  const size = LARGE + tail.length;
  const requests: number[] = [];
  const opened = counted(engine);
  using mounted = mountFixture(opened, {
    host: testHost("book.pdf"),
    source: {
      kind: "ranged",
      key: "book.pdf",
      name: "book.pdf",
      size,
      read: async (offset: number, length: number) => {
        requests.push(length);
        if (length > 1024 * 1024)
          throw new Error("selection requested the rest of the PDF");
        const bytes = new Uint8Array(length).fill(32);
        if (offset === 0) bytes.set(head);
        if (offset + length === size) bytes.set(tail, length - tail.length);
        return bytes;
      },
    },
  });
  const { reader } = mounted;
  await within("ready", reader.whenReady());
  await within("first page", reader.settled());
  requests.length = 0;
  await land(reader, "#page=1&selection=0,0,0,1");
  return { requests, opens: opened.loads, status: reader.state.get().status };
}

export interface LegacySelectionReport {
  readonly large: Awaited<ReturnType<typeof largeSelection>>;
  readonly version: string;
  readonly read: Readonly<Record<string, ReadReport>>;
  readonly write: WriteReport;
  readonly fallbacks: FallbackReport;
  readonly lifecycle: LifecycleReport;
}

export async function run(): Promise<LegacySelectionReport> {
  installStyles();
  using engine = testEngine();
  const { version } = await obsidianPdfJs();
  return {
    version,
    large: await largeSelection(engine),
    read: {
      "mock-form p1": await readDirection(engine, {
        name: "pdf-reader/mock-form.pdf",
        pageIndex: 0,
        count: 10,
      }),
      "sakimas-song p5": await readDirection(engine, {
        name: "sakimas-song/sakimas-song.pdf",
        pageIndex: 4,
        count: 10,
      }),
    },
    write: await writeDirection(engine, {
      name: "pdf-reader/mock-form.pdf",
      pageIndex: 0,
      count: 5,
    }),
    fallbacks: await fallbacks(engine),
    lifecycle: await lifecycle(engine),
  };
}
