import type { HeadlessDocument } from "#/core/document/document.ts";
import type { ReaderLogRecord } from "#/core/host.ts";
import type { ImageReduction } from "#/pdfjs.ts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import {
  FeatureTest,
  getDocument,
  PasswordException,
  PasswordResponses,
  PDFDataRangeTransport,
  PDFWorker,
} from "@zotlit/pdfjs/lib";

import { manageDocument } from "#/core/document/document.ts";
import { changedRead, PdfLoadError } from "#/core/engine/error.ts";
import { logNow, logTo } from "#/core/internal/log.ts";
import { readerServices } from "#/core/internal/scheduler.ts";

export interface EnginePlatform {
  readonly isIosApp: boolean;
  readonly isAndroidApp: boolean;
  /** Also true on an iPhone and an iPad, whose shortcuts use Command. */
  readonly isMacOS: boolean;
  readonly isWin: boolean;
  readonly isLinux: boolean;
}

/** The PDF.js worker script and the files of its `cmaps`, `standard_fonts` and `wasm` folders, keyed `<folder>/<file>`. */
export interface PdfjsData {
  readonly worker: Uint8Array<ArrayBuffer>;
  readonly files: ReadonlyMap<string, Uint8Array<ArrayBuffer>>;
}

export interface PdfjsDataSource {
  read(): Promise<PdfjsData>;
}

export interface PdfEngineOptions {
  readonly idPrefix: string;
  readonly platform: EnginePlatform;
  readonly data: PdfjsDataSource;
  log?(record: ReaderLogRecord): void;
}

export interface DocumentBytes {
  /** A copy from PDF.js can fetch all the missing ranges. */
  copyWhole(
    signal: AbortSignal,
    copy: () => Promise<Uint8Array>,
  ): Promise<Uint8Array | null>;
  readMd5(
    signal: AbortSignal,
    readHeld: (offset: number, length: number) => Promise<Uint8Array>,
  ): Promise<string>;
}

export interface WholeDocumentSource {
  readonly kind?: "whole";
  readonly key: string;
  readonly name: string;
  readonly md5?: string;
  readonly owner?: string;
  readonly ownerName?: string;
  read(signal: AbortSignal): Promise<Uint8Array>;
  watch?(onChange: () => void): () => void;
}

/** A whole source of this package, not of the public contract. */
export interface ReleasingSource extends WholeDocumentSource {
  /** Stop the worker as soon as this document closes if no other load or document needs it. */
  readonly releaseWorkerOnClose: boolean;
}

export interface RangedDocumentSource {
  readonly kind: "ranged";
  readonly key: string;
  readonly name: string;
  readonly md5?: string;
  readonly owner?: string;
  readonly ownerName?: string;
  readonly size: number;
  read(
    offset: number,
    length: number,
    signal: AbortSignal,
  ): Promise<Uint8Array>;
}

export type DocumentSource = WholeDocumentSource | RangedDocumentSource;

/** A notification reloads the source. A "changed" notification asks the reader to show Open again first. */
export type WatchedSource = DocumentSource &
  Partial<DocumentBytes> & {
    watch?(onChange: (reason?: "changed") => void): () => void;
    /**
     * Gives the source that this load reads, when the host chooses how to read
     * the file at each load. It rejects with `PdfLoadError` reason `too-large`
     * when only a whole read of a large file is left and `large` is false: the
     * reader passes `large: true` after the researcher chose "Load anyway".
     */
    pick?(
      signal: AbortSignal,
      options: { readonly large: boolean },
    ): Promise<DocumentSource>;
  };

export interface PdfEngine extends Disposable {
  load(
    source: DocumentSource,
    options?: {
      readonly password?: Redacted.Redacted<string>;
      readonly signal?: AbortSignal;
      readonly ownerDocument?: Document;
      /**
       * Called once when a read of a ranged source fails after the load:
       * pdf.js has no way to hear of it, and waits for that range for as
       * long as the document is open.
       */
      readonly onReadFailure?: (error: PdfLoadError) => void;
      /** The caller loads the source again when it changes, so a read that finds it changed is expected. */
      readonly reloadsOnChange?: boolean;
    },
  ): Promise<HeadlessDocument>;
}

const RANGE_CHUNK = 128 * 1024;
// A pdf.js worker frees the memory of a closed document only at its next garbage collection, which an idle worker may not run for minutes.
const WORKER_IDLE_MS = 1000;
const STARTXREF_WINDOW = 1024;

const IMAGE_REDUCTION = {
  mobile: {
    minPixels: 1e6,
    picturePixels: 8e6,
    pagePixels: 16e6,
    documentPixels: 16e6,
    browserJpegPixels: 12e6,
  },
  desktop: {
    minPixels: 1e6,
    picturePixels: 32e6,
    pagePixels: 64e6,
    documentPixels: 64e6,
    browserJpegPixels: 64e6,
  },
} satisfies Record<"mobile" | "desktop", ImageReduction>;

class SourceTransport extends PDFDataRangeTransport {
  readonly failed: Promise<never>;
  readonly #source: RangedDocumentSource;
  readonly #aborted = new AbortController();
  readonly #signal: AbortSignal;
  readonly #fail: (error: PdfLoadError) => void;
  readonly #chunks = new Map<number, Promise<Uint8Array>>();
  readonly #log: (line: Effect.Effect<void>) => void;
  #reads = 0;
  #asked = false;

  constructor(
    source: RangedDocumentSource,
    signal: AbortSignal,
    log: (line: Effect.Effect<void>) => void,
  ) {
    super(source.size, null);
    this.#source = source;
    this.#log = log;
    this.#signal = AbortSignal.any([signal, this.#aborted.signal]);
    const failure = Promise.withResolvers<never>();
    failure.promise.catch(() => undefined);
    this.failed = failure.promise;
    this.#fail = failure.reject;
    this.#fetch(0, RANGE_CHUNK);
    this.#fetch(Math.max(0, source.size - STARTXREF_WINDOW), source.size);
  }

  #fetch(begin: number, end: number): void {
    const { size } = this.#source;
    const stop = Math.min(size, end);
    let run: number | null = null;
    for (
      let chunk = Math.floor(begin / RANGE_CHUNK) * RANGE_CHUNK;
      ;
      chunk += RANGE_CHUNK
    ) {
      const inside = chunk < stop;
      if (inside && !this.#chunks.has(chunk)) {
        run ??= chunk;
        continue;
      }
      if (run !== null) this.#read(run, Math.min(size, chunk));
      run = null;
      if (!inside) return;
    }
  }

  #read(begin: number, end: number): void {
    const first = this.#reads++ === 0;
    const started = performance.now();
    const line = (
      record: Effect.Effect<void>,
      fields: Readonly<Record<string, unknown>> = {},
    ) =>
      this.#log(
        record.pipe(
          Effect.annotateLogs({
            begin,
            end,
            ms: Math.round(performance.now() - started),
            ...fields,
          }),
        ),
      );
    if (first) line(Effect.logDebug("Asked the source for its first range"));
    const read = this.#source
      .read(begin, end - begin, this.#signal)
      .then((bytes) => {
        if (bytes.byteLength !== end - begin)
          throw new Error(
            "The PDF source returned a different number of bytes",
          );
        return bytes;
      });
    read.then(
      () => {
        if (first) line(Effect.logDebug("The source gave its first range"));
      },
      (error: unknown) => {
        if (!this.#signal.aborted)
          line(Effect.logDebug("A read of a range failed"), { error });
      },
    );
    for (let chunk = begin; chunk < end; chunk += RANGE_CHUNK) {
      const offset = chunk - begin;
      const part = read.then((bytes) =>
        bytes.subarray(offset, offset + RANGE_CHUNK),
      );
      // pdf.js may never ask for a chunk read ahead, as when the load fails first.
      part.catch(() => undefined);
      this.#chunks.set(chunk, part);
    }
  }

  override requestDataRange(begin: number, end: number): void {
    const signal = this.#signal;
    const firstAsk = !this.#asked;
    this.#asked = true;
    const asked = performance.now();
    if (firstAsk)
      this.#log(
        Effect.logDebug("pdf.js asked for its first range").pipe(
          Effect.annotateLogs({ begin, end }),
        ),
      );
    const first = Math.floor(begin / RANGE_CHUNK) * RANGE_CHUNK;
    this.#fetch(first, end);
    const parts: Promise<Uint8Array>[] = [];
    for (let chunk = first; chunk < end; chunk += RANGE_CHUNK) {
      parts.push(this.#chunks.get(chunk)!);
      this.#chunks.delete(chunk);
    }
    Promise.all(parts).then(
      (chunks) => {
        if (signal.aborted) return;
        const range = new Uint8Array(end - begin);
        let at = first;
        for (const chunk of chunks) {
          const from = Math.max(begin, at);
          const to = Math.min(end, at + chunk.byteLength);
          if (to > from)
            range.set(chunk.subarray(from - at, to - at), from - begin);
          at += chunk.byteLength;
        }
        this.onDataRange(begin, range);
        if (firstAsk)
          this.#log(
            Effect.logDebug("Gave pdf.js its first range").pipe(
              Effect.annotateLogs({
                begin,
                end,
                ms: Math.round(performance.now() - asked),
              }),
            ),
          );
      },
      (cause: unknown) => {
        if (!signal.aborted)
          this.#fail(
            isPdfLoadError(cause)
              ? cause
              : PdfLoadError.make({ reason: "unreadable", cause }),
          );
      },
    );
  }

  override abort(): void {
    this.#aborted.abort();
  }
}

const isPdfLoadError = Schema.is(PdfLoadError);

const DATA_FOLDERS: Readonly<Record<string, string>> = {
  cMapUrl: "cmaps",
  standardFontDataUrl: "standard_fonts",
  wasmUrl: "wasm",
};

function dataFactory(files: PdfjsData["files"]) {
  return class BinaryDataFactory {
    fetch({
      kind,
      filename,
    }: {
      readonly kind: string;
      readonly filename: string;
    }): Promise<Uint8Array> {
      const bytes = files.get(`${DATA_FOLDERS[kind]}/${filename}`);
      return bytes
        ? Promise.resolve(bytes)
        : Promise.reject(
            new Error(`The PDF.js data has no ${kind} file named ${filename}`),
          );
    }
  };
}

function classify(cause: unknown): PdfLoadError {
  if (isPdfLoadError(cause)) return cause;
  if (cause instanceof PasswordException) {
    return PdfLoadError.make({
      reason:
        cause.code === PasswordResponses.INCORRECT_PASSWORD
          ? "password-incorrect"
          : "password-required",
      cause,
    });
  }
  return PdfLoadError.make({ reason: "invalid", cause });
}

export function pdfjsOptionsFor(host: EnginePlatform) {
  const { isAndroidApp, isIosApp, isLinux, isMacOS, isWin } = host;
  return {
    platform: {
      isAndroid: isAndroidApp,
      isLinux,
      isMac: isMacOS,
      isWindows: isWin,
      isFirefox: false,
      isChromium: !isIosApp,
    },
    imageReduction:
      IMAGE_REDUCTION[isAndroidApp || isIosApp ? "mobile" : "desktop"],
  };
}

export function createPdfEngine(options: PdfEngineOptions): PdfEngine {
  const { platform, imageReduction } = pdfjsOptionsFor(options.platform);
  FeatureTest.setPlatform(platform);
  const disposal = new AbortController();
  const disposed = new Promise<void>((resolve) => {
    disposal.signal.addEventListener("abort", () => resolve(), { once: true });
  });
  const destroy = (task: { destroy(): Promise<void> }) =>
    Promise.race([task.destroy(), disposed]);
  const retirements = new Set<() => void>();
  let data: Promise<PdfjsData> | null = null;
  const readData = (): Promise<PdfjsData> => {
    if (data) return data;
    const read = options.data.read();
    data = read;
    read.catch(() => {
      if (data === read) data = null;
    });
    return read;
  };
  let spawned: {
    readonly url: string;
    readonly worker: Worker;
    readonly port: PDFWorker;
  } | null = null;
  let users = 0;
  let idle: Fiber.Fiber<void> | null = null;

  const stopWorker = () => {
    if (!spawned) return;
    spawned.port.destroy();
    spawned.worker.terminate();
    URL.revokeObjectURL(spawned.url);
    spawned = null;
  };
  const cancelIdle = () => {
    idle?.interruptUnsafe();
    idle = null;
  };
  const holdWorker = () => {
    users++;
    cancelIdle();
  };
  const releaseWorker = (immediate = false) => {
    users--;
    if (users > 0 || disposal.signal.aborted || !spawned) return;
    if (immediate) {
      stopWorker();
      return;
    }
    idle = Effect.runForkWith(readerServices)(
      Effect.sleep(WORKER_IDLE_MS).pipe(
        Effect.andThen(
          Effect.sync(() => {
            idle = null;
            stopWorker();
          }),
        ),
        Effect.andThen(Effect.logDebug("Stopped the idle pdf.js worker")),
        logTo(options, "engine"),
      ),
    );
  };

  const pdfWorker = (script: Uint8Array<ArrayBuffer>): PDFWorker => {
    if (!spawned) {
      const url = URL.createObjectURL(
        new Blob([script], { type: "text/javascript" }),
      );
      const worker = new Worker(url, { name: `${options.idPrefix}-pdfjs` });
      worker.addEventListener("error", (event) =>
        logNow(
          options,
          "engine",
          Effect.logError("The pdf.js worker failed").pipe(
            Effect.annotateLogs({
              message: event.message,
              file: event.filename,
              line: event.lineno,
            }),
          ),
        ),
      );
      spawned = { url, worker, port: PDFWorker.create({ port: worker }) };
    }
    return spawned.port;
  };

  const open = (
    source: DocumentSource & Partial<DocumentBytes>,
    access: {
      readonly password?: Redacted.Redacted<string>;
      readonly ownerDocument?: Document;
      readonly onReadFailure?: (error: PdfLoadError) => void;
      readonly reloadsOnChange?: boolean;
    },
  ): Effect.Effect<HeadlessDocument, PdfLoadError> => {
    const lifetime = new AbortController();
    return Effect.gen(function* () {
      yield* Effect.logDebug("Started to load a PDF").pipe(
        Effect.annotateLogs({
          ...(source.kind === "ranged" ? { bytes: source.size } : {}),
          worker: spawned === null ? "starts" : "reused",
        }),
      );
      const pdfjsRead = readData();
      const reads = AbortSignal.any([lifetime.signal, disposal.signal]);
      const transport =
        source.kind === "ranged"
          ? new SourceTransport(source, reads, (line) =>
              logNow(
                options,
                "engine",
                line.pipe(
                  Effect.annotateLogs({ source: source.key, kind: "ranged" }),
                ),
              ),
            )
          : null;
      const data =
        source.kind === "ranged"
          ? undefined
          : yield* Effect.tryPromise({
              try: (signal) => source.read(signal),
              catch: (cause) =>
                isPdfLoadError(cause)
                  ? cause
                  : PdfLoadError.make({ reason: "unreadable", cause }),
            });
      const bytes = source.kind === "ranged" ? source.size : data?.byteLength;
      const pdfjs = yield* Effect.tryPromise({
        try: () => pdfjsRead,
        catch: (cause) => PdfLoadError.make({ reason: "pdfjs-data", cause }),
      }).pipe(Effect.tapError(() => Effect.sync(() => lifetime.abort())));
      const starts = spawned === null;
      const worker = pdfWorker(pdfjs.worker);
      if (starts) yield* Effect.logDebug("Started the pdf.js worker");
      yield* Effect.logDebug("Asked pdf.js to load a PDF");
      const ownerDocument = access.ownerDocument ?? document;
      const task = getDocument({
        ...(transport
          ? {
              range: transport,
              length: transport.length,
              disableAutoFetch: true,
              disableStream: true,
              rangeChunkSize: RANGE_CHUNK,
            }
          : { data }),
        password:
          access.password === undefined
            ? undefined
            : Redacted.value(access.password),
        ownerDocument,
        worker,
        docBaseId: options.idPrefix,
        useWorkerFetch: false,
        BinaryDataFactory: dataFactory(pdfjs.files),
        wasmUrl: "zpr-wasm/",
        cMapPacked: true,
        imageReduction,
      });
      const proxy = yield* Effect.tryPromise({
        try: () =>
          transport
            ? Promise.race([task.promise, transport.failed])
            : task.promise,
        catch: classify,
      }).pipe(
        Effect.onError(() =>
          Effect.promise(() => {
            lifetime.abort();
            return destroy(task);
          }),
        ),
      );
      yield* Effect.logDebug("Loaded a PDF").pipe(
        Effect.annotateLogs({ bytes, pages: proxy.numPages }),
      );
      const copy = () => proxy.getData();
      const managed = manageDocument(
        proxy,
        { ownerDocument, key: source.key },
        () => (source.copyWhole ? source.copyWhole(reads, copy) : copy()),
      );
      const retire = () => {
        managed.retire();
        lifetime.abort();
      };
      retirements.add(retire);
      holdWorker();
      transport?.failed.catch((error: unknown) => {
        if (!retirements.has(retire) || !isPdfLoadError(error)) return;
        logNow(
          options,
          "engine",
          (changedRead(error) && access.reloadsOnChange
            ? Effect.logDebug("A read found the PDF changed after it opened")
            : Effect.logWarning("A read failed after the PDF opened")
          ).pipe(Effect.annotateLogs({ source: source.key, error })),
        );
        access.onReadFailure?.(error);
      });
      return {
        ...managed.document,
        knownMd5: source.md5 ?? null,
        readMd5: async () =>
          source.md5 ??
          (await source.readMd5?.(reads, (offset, length) =>
            proxy.getDataRange(offset, offset + length),
          )) ??
          null,
        openIn: (viewer) => viewer.open(proxy),
        [Symbol.asyncDispose]: async () => {
          if (!retirements.delete(retire)) return;
          retire();
          try {
            await destroy(task);
          } finally {
            releaseWorker(
              "releaseWorkerOnClose" in source &&
                source.releaseWorkerOnClose === true,
            );
          }
        },
      } satisfies HeadlessDocument;
    }).pipe(
      Effect.tapError((error) =>
        (error.reason.startsWith("password")
          ? Effect.logDebug("The PDF asks for a password")
          : Effect.logWarning("Could not load a PDF")
        ).pipe(Effect.annotateLogs({ error })),
      ),
      Effect.annotateLogs({ source: source.key, kind: source.kind ?? "whole" }),
      Effect.withLogSpan("load"),
      logTo(options, "engine"),
    );
  };

  return {
    async load(source, loadOptions = {}) {
      if (disposal.signal.aborted)
        throw PdfLoadError.make({ reason: "engine-disposed" });
      holdWorker();
      const exit = await Effect.runPromiseExitWith(readerServices)(
        open(source, loadOptions),
        {
          signal: loadOptions.signal
            ? AbortSignal.any([loadOptions.signal, disposal.signal])
            : disposal.signal,
        },
      ).finally(releaseWorker);
      if (Exit.isSuccess(exit)) return exit.value;
      const failure = Cause.findErrorOption(exit.cause);
      if (Option.isSome(failure)) throw failure.value;
      if (Cause.hasInterrupts(exit.cause)) {
        throw PdfLoadError.make({
          reason: disposal.signal.aborted ? "engine-disposed" : "aborted",
        });
      }
      throw PdfLoadError.make({
        reason: "invalid",
        cause: Cause.squash(exit.cause),
      });
    },
    [Symbol.dispose]() {
      if (disposal.signal.aborted) return;
      disposal.abort();
      for (const retire of retirements) retire();
      retirements.clear();
      cancelIdle();
      stopWorker();
    },
  };
}
