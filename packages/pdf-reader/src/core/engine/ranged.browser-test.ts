import type {
  HeadlessDocument,
  PdfEngine,
  PdfReader,
  RangedDocumentSource,
  ReaderLogRecord,
  ReaderState,
  WatchedSource,
} from "#/core/index.ts";
import { Schema } from "effect";

import { PDFDataRangeTransport } from "@zotlit/pdfjs/lib";

import { createPdfEngine, PdfLoadError } from "#/core/index.ts";
import { testFetchData } from "#test/data.ts";
import { testHost } from "#test/host.ts";
import { bookPdf } from "#test/pdf.ts";
import { mountFixture, observeFor, within } from "#test/reader.ts";

const isPdfLoadError = Schema.is(PdfLoadError);

const PAGES = 1000;
const PADDING = 20 * 1024 * 1024;

export interface Traffic {
  readonly reads: number;
  readonly bytes: number;
}

export interface RangedReport {
  readonly size: number;
  readonly pages: number;
  readonly firstPage: Traffic;
  readonly idle: Traffic;
  readonly lastPage: Traffic;
  readonly unreadable: {
    readonly outcome: string;
    readonly unhandled: readonly string[];
  };
  readonly disposedDuringRead: {
    readonly outcome: string;
    readonly delivered: number;
    readonly errors: readonly string[];
  };
  readonly watched: { readonly before: number; readonly after: number };
  readonly wholeBytes: boolean;
  readonly surplus: string;
  readonly lateFailure: LateRead;
  readonly lateChange: LateRead;
  readonly lateChangeUnwatched: LateRead;
  readonly earlyFailure: EarlyRead;
  readonly logs: OpenLogs;
}

export interface OpenLogs {
  readonly opened: readonly string[];
  readonly reloaded: readonly string[];
  readonly hung: readonly string[];
  readonly failedRanges: readonly string[];
  readonly waitsForReload: readonly string[];
}

export interface EarlyRead {
  readonly outcome: string;
  readonly overlay: string | null;
}

export interface LateRead {
  readonly outcome: string;
  readonly warnings: number;
  readonly failedReads: number;
  readonly painted: boolean | null;
  readonly overlay: string | null;
}

function lineOf({ level, area, message, fields }: ReaderLogRecord): string {
  const range =
    typeof fields["begin"] === "number"
      ? ` [${String(fields["begin"])}, ${String(fields["end"])})`
      : "";
  return `${level} ${area} ${message}${range}`;
}

function logLines() {
  const lines: string[] = [];
  const log = (record: ReaderLogRecord) => lines.push(lineOf(record));
  return { lines, log, host: { ...testHost(), log } };
}

interface Stub extends RangedDocumentSource {
  readonly reads: (readonly [offset: number, length: number])[];
  settled(): Promise<unknown>;
}

function rangedStub(
  bytes: Uint8Array,
  read: (offset: number, length: number) => Promise<Uint8Array> = async (
    offset,
    length,
  ) => bytes.slice(offset, offset + length),
): Stub {
  const reads: (readonly [number, number])[] = [];
  const answers: Promise<Uint8Array>[] = [];
  return {
    kind: "ranged",
    key: "padded.pdf",
    name: "padded.pdf",
    size: bytes.length,
    reads,
    settled: () => Promise.allSettled(answers),
    read: (offset, length) => {
      reads.push([offset, length]);
      const answer = read(offset, length);
      answers.push(answer);
      return answer;
    },
  };
}

function traffic(stub: Stub): Traffic {
  return {
    reads: stub.reads.length,
    bytes: stub.reads.reduce((sum, [, length]) => sum + length, 0),
  };
}

function since(after: Traffic, before: Traffic): Traffic {
  return {
    reads: after.reads - before.reads,
    bytes: after.bytes - before.bytes,
  };
}

async function touch(document: HeadlessDocument, pageIndex: number) {
  const page = await document.page(pageIndex);
  if (!page) throw new Error(`page ${pageIndex} is missing`);
  await page.getOperatorList();
  await page.getTextContent();
}

async function outcome(load: Promise<HeadlessDocument>): Promise<string> {
  return load.then(
    async (document) => {
      await document[Symbol.asyncDispose]();
      return "loaded";
    },
    (error: unknown) => (isPdfLoadError(error) ? error.reason : String(error)),
  );
}

async function disposedDuringRead(bytes: Uint8Array) {
  const engine = createPdfEngine({ idPrefix: "x", fetchData: testFetchData });
  const errors: string[] = [];
  const onError = (event: ErrorEvent) => errors.push(String(event.error));
  const onRejection = (event: PromiseRejectionEvent) =>
    errors.push(String(event.reason));
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  let delivered = 0;
  const { prototype } = PDFDataRangeTransport;
  const deliver = Object.getOwnPropertyDescriptor(prototype, "onDataRange")!;
  Object.defineProperty(prototype, "onDataRange", {
    ...deliver,
    value(this: PDFDataRangeTransport, begin: number, chunk: Uint8Array) {
      delivered++;
      Reflect.apply(deliver.value as (...args: unknown[]) => void, this, [
        begin,
        chunk,
      ]);
    },
  });
  try {
    const reading = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const stub = rangedStub(bytes, async (offset, length) => {
      reading.resolve();
      await release.promise;
      return bytes.slice(offset, offset + length);
    });
    const load = engine.load(stub);
    await reading.promise;
    engine[Symbol.dispose]();
    release.resolve();
    const settled = await outcome(load);
    await stub.settled();
    return { outcome: settled, delivered, errors };
  } finally {
    Object.defineProperty(prototype, "onDataRange", deliver);
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
  }
}

/** Every read fails, so the load fails; a chunk that the engine read ahead and pdf.js never asked for must not reject unhandled. */
async function unreadable(
  bytes: Uint8Array,
  failedRanges: string[] = [],
): Promise<RangedReport["unreadable"]> {
  using engine = createPdfEngine({
    idPrefix: "u",
    fetchData: testFetchData,
    log: (record) => {
      if (record.message === "A read of a range failed")
        failedRanges.push(lineOf(record));
    },
  });
  const unhandled: string[] = [];
  const onRejection = (event: PromiseRejectionEvent) =>
    unhandled.push(String(event.reason));
  window.addEventListener("unhandledrejection", onRejection);
  try {
    const stub = rangedStub(bytes, () => Promise.reject(new Error("offline")));
    const settled = await outcome(engine.load(stub));
    await stub.settled();
    await observeFor(100, "no read rejects unhandled after the failed load");
    return { outcome: settled, unhandled };
  } finally {
    window.removeEventListener("unhandledrejection", onRejection);
  }
}

async function watched() {
  using engine = createPdfEngine({ idPrefix: "w", fetchData: testFetchData });
  let bytes = bookPdf(3, 0);
  const listeners = new Set<() => void>();
  const source: WatchedSource = {
    kind: "ranged",
    key: "book.pdf",
    name: "book.pdf",
    get size() {
      return bytes.length;
    },
    read: async (offset, length) => bytes.slice(offset, offset + length),
    watch: (onChange) => {
      listeners.add(onChange);
      return () => {
        listeners.delete(onChange);
      };
    },
  };
  using mounted = mountFixture(engine, { source });
  const pages = async () => {
    await within("ready", mounted.reader.whenReady());
    return mounted.reader.document.get()?.proxy.numPages ?? 0;
  };
  const before = await pages();
  bytes = bookPdf(5, 0);
  for (const listener of listeners) listener();
  return { before, after: await pages() };
}

function errorOverlay(reader: PdfReader): Element | null {
  return reader.root.querySelector("[data-zpr-part='error']");
}

/** The chrome subscribes to the reader's state in an effect, which Preact runs after a frame or 35 ms. A reader that fails before that shows its error after its state says `failed`. */
async function errorShown(reader: PdfReader): Promise<void> {
  if (errorOverlay(reader)) return;
  const shown = Promise.withResolvers<void>();
  const observer = new MutationObserver(() => {
    if (errorOverlay(reader)) shown.resolve();
  });
  observer.observe(reader.root, { childList: true, subtree: true });
  try {
    await shown.promise;
  } finally {
    observer.disconnect();
  }
}

/** A read fails after the document is open, as when the file loses its read permission or its disk goes away; the reader then goes to a page that it has not read. */
async function lateRead(
  bytes: Uint8Array,
  {
    failure,
    shows,
    watched = true,
    logged = [],
  }: {
    readonly failure: Error;
    readonly shows: "error" | "document";
    readonly watched?: boolean;
    readonly logged?: string[];
  },
): Promise<LateRead> {
  let warnings = 0;
  using engine = createPdfEngine({
    idPrefix: "l",
    fetchData: testFetchData,
    log: ({ level }) => {
      if (level === "warn") warnings++;
    },
  });
  let failing = false;
  let failed = 0;
  const failedRead = Promise.withResolvers<void>();
  const stub = rangedStub(bytes, async (offset, length) => {
    if (failing) {
      failed++;
      failedRead.resolve();
      throw failure;
    }
    return bytes.slice(offset, offset + length);
  });
  const source: WatchedSource = watched
    ? { ...stub, watch: () => () => {} }
    : stub;
  using mounted = mountFixture(engine, {
    source,
    host: { ...testHost(), log: (record) => logged.push(lineOf(record)) },
  });
  const { reader } = mounted;
  await within("ready", reader.whenReady());
  failing = true;
  void reader.navigate({ pageIndex: PAGES - 1 });
  void reader.document.get()?.textContent(PAGES - 1);
  await within("the failed read", failedRead.promise);
  if (shows === "error")
    await within(
      "the error after the failed read",
      errorShown(reader),
      5000,
    ).catch(() => undefined);
  else
    await observeFor(
      300,
      "the reader keeps the document after a read that found the file changed",
    );
  return {
    outcome: outcomeOf(reader.state.get()),
    warnings,
    failedReads: failed,
    painted: reader.pageAt(PAGES - 1)?.rendered ?? null,
    overlay: errorOverlay(reader)?.getAttribute("data-reason") ?? null,
  };
}

function changed(): Error {
  return Object.assign(new Error("book.pdf changed on disk"), {
    reason: "changed",
  });
}

function outcomeOf(state: ReaderState): string {
  return state.status === "failed"
    ? (state.failure?.reason ?? "failed")
    : `still ${state.status}`;
}

/** A read fails after the engine loaded the document and before the reader shows it: the page labels that the reader waits for need a range that fails. */
async function earlyRead(bytes: Uint8Array): Promise<EarlyRead> {
  using engine = createPdfEngine({ idPrefix: "e", fetchData: testFetchData });
  let failing = false;
  const failedRead = Promise.withResolvers<void>();
  const stub = rangedStub(bytes, async (offset, length) => {
    if (failing) {
      failedRead.resolve();
      throw new Error("EIO: i/o error");
    }
    return bytes.slice(offset, offset + length);
  });
  const shown: PdfEngine = {
    load: async (source, options) => {
      const document = await engine.load(source, options);
      failing = true;
      Object.assign(document.proxy, {
        getPageLabels: () => document.textContent(PAGES - 1).then(() => null),
      });
      return document;
    },
    [Symbol.dispose]: () => {},
  };
  using mounted = mountFixture(shown, {
    source: { ...stub, watch: () => () => {} },
  });
  const { reader } = mounted;
  await within("the failed read", failedRead.promise);
  await within(
    "the error after the failed read",
    errorShown(reader),
    5000,
  ).catch(() => undefined);
  return {
    outcome: outcomeOf(reader.state.get()),
    overlay: errorOverlay(reader)?.getAttribute("data-reason") ?? null,
  };
}

async function wholeBytes() {
  using engine = createPdfEngine({ idPrefix: "b", fetchData: testFetchData });
  const bytes = bookPdf(3, 2 * 1024 * 1024);
  await using document = await engine.load(rangedStub(bytes));
  const data = await document.bytes();
  return (
    data?.length === bytes.length &&
    data.every((byte, index) => byte === bytes[index])
  );
}

async function openLogs(
  bytes: Uint8Array,
): Promise<Omit<OpenLogs, "failedRanges" | "waitsForReload">> {
  const opened = logLines();
  using engine = createPdfEngine({
    idPrefix: "o",
    fetchData: testFetchData,
    log: opened.log,
  });
  const changes = new Set<() => void>();
  using mounted = mountFixture(engine, {
    source: {
      ...rangedStub(bytes),
      watch: (onChange) => {
        changes.add(onChange);
        return () => changes.delete(onChange);
      },
    },
    host: opened.host,
    deferUntilVisible: true,
  });
  await within("ready", mounted.reader.whenReady());
  const openedLines = [...opened.lines];
  opened.lines.length = 0;
  for (const change of changes) change();
  await within("ready after the reload", mounted.reader.whenReady());

  const hung = logLines();
  using stalled = createPdfEngine({
    idPrefix: "h",
    fetchData: testFetchData,
    log: hung.log,
  });
  const hanging = mountFixture(stalled, {
    source: rangedStub(bytes, () => new Promise<Uint8Array>(() => {})),
    host: hung.host,
  });
  await observeFor(500, "no read answers");
  const hungLines = [...hung.lines];
  hanging[Symbol.dispose]();
  return {
    opened: openedLines,
    reloaded: opened.lines.slice(0, 2),
    hung: hungLines,
  };
}

export async function run(): Promise<RangedReport> {
  const bytes = bookPdf(PAGES, PADDING);
  using engine = createPdfEngine({ idPrefix: "r", fetchData: testFetchData });
  const stub = rangedStub(bytes);
  await using document = await engine.load(stub);
  await touch(document, 0);
  const firstPage = traffic(stub);
  await observeFor(
    300,
    "pdf.js asks for no byte range while the document is idle",
  );
  const idle = since(traffic(stub), firstPage);
  await touch(document, document.proxy.numPages - 1);
  const lastPage = traffic(stub);
  const failedRanges: string[] = [];
  const waitsForReload: string[] = [];
  return {
    size: bytes.length,
    pages: document.proxy.numPages,
    firstPage,
    idle,
    lastPage,
    unreadable: await unreadable(bytes, failedRanges),
    disposedDuringRead: await disposedDuringRead(bytes),
    watched: await watched(),
    wholeBytes: await wholeBytes(),
    surplus: await outcome(
      engine.load(
        rangedStub(bytes, async (offset, length) => {
          const part = new Uint8Array(length + 1);
          part.set(bytes.subarray(offset, offset + length));
          return part;
        }),
      ),
    ),
    lateFailure: await lateRead(bytes, {
      failure: Object.assign(new Error("EACCES: permission denied"), {
        code: "EACCES",
      }),
      shows: "error",
    }),
    lateChange: await lateRead(bytes, {
      failure: changed(),
      shows: "document",
      logged: waitsForReload,
    }),
    lateChangeUnwatched: await lateRead(bytes, {
      failure: changed(),
      shows: "error",
      watched: false,
    }),
    earlyFailure: await earlyRead(bytes),
    logs: {
      ...(await openLogs(bytes)),
      failedRanges,
      waitsForReload: waitsForReload.filter((line) =>
        line.includes("waits for the source"),
      ),
    },
  };
}
