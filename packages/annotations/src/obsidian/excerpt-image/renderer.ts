import { Effect } from "effect";

import { scopedBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import type {
  HeadlessDocument,
  LoadOptions,
  WholeDocumentSource,
} from "@zotlit/reader-api";

import type { ExcerptRequest } from "./contract.ts";
import { excerptSourceIdentity } from "./contract.ts";
import {
  clipExcerptBounds,
  excerptBounds,
  paintInk,
  viewportBounds,
} from "./geometry.ts";
import type {
  BorrowedExcerptCrop,
  ExcerptCropPage,
  ExcerptReaderDocuments,
} from "./reader-borrow.ts";
import { MAX_PDF_BYTES, borrowedExcerptPage } from "./reader-borrow.ts";

import { encodeExcerptImage } from "#core/excerpt-image/encode.ts";
import { ExcerptImageError } from "#core/excerpt-image/error.ts";
import {
  openExcerptFile,
  pdfStamp,
  readBounded,
} from "#core/excerpt-image/file.ts";

export interface ExcerptRenderTask {
  promise: Promise<void>;
  cancel(): void;
  onContinue?: (continueCallback: () => void) => void;
  readonly isBlurredByErrors: boolean;
}
export type ExcerptDocument = Pick<HeadlessDocument, "page"> & AsyncDisposable;

export interface ExcerptEngine {
  readonly id: string;
  load(
    source: WholeDocumentSource,
    options?: Pick<LoadOptions, "signal">,
  ): Promise<ExcerptDocument>;
}

interface PdfPage extends ExcerptCropPage {
  cleanup(): boolean;
}
interface SchedulingSlot {
  task: unknown;
  _useRequestAnimationFrame: boolean;
}
function isSchedulingSlot(
  candidate: unknown,
  task: ExcerptRenderTask,
): candidate is SchedulingSlot {
  return (
    typeof candidate === "object" &&
    candidate !== null &&
    "task" in candidate &&
    candidate.task === task &&
    "_useRequestAnimationFrame" in candidate &&
    typeof candidate._useRequestAnimationFrame === "boolean"
  );
}
export function usePromiseScheduling(
  page: unknown,
  task: ExcerptRenderTask,
): void {
  if (
    !page ||
    typeof page !== "object" ||
    !("_intentStates" in page) ||
    !(page._intentStates instanceof Map)
  ) {
    throw new Error("Unsupported PDF.js intent state");
  }
  const matches: SchedulingSlot[] = [];
  const intentStates: Map<unknown, unknown> = page._intentStates;
  for (const state of intentStates.values()) {
    if (
      typeof state !== "object" ||
      state === null ||
      !("renderTasks" in state) ||
      !(state.renderTasks instanceof Set)
    )
      continue;
    const renderTasks: Set<unknown> = state.renderTasks;
    for (const candidate of renderTasks) {
      if (isSchedulingSlot(candidate, task)) matches.push(candidate);
    }
  }
  if (matches.length !== 1) throw new Error("Unsupported PDF.js render task");
  matches[0]!._useRequestAnimationFrame = false;
}

export type ExcerptRendererPhase =
  | "pdf-reading"
  | "document-loading"
  | "page-rendering";

export interface ExcerptRendererLoads {
  borrowed: number;
  detached: number;
  fileOpens: number;
  documentLoads: number;
}

export interface ExcerptRendererDiagnosticSnapshot {
  phase: ExcerptRendererPhase | "idle";
  jobActive: boolean;
  fileOpen: boolean;
  documentOpen: boolean;
  renderTaskActive: boolean;
  canvas: { width: number; height: number } | null;
  lastCanvas: { width: number; height: number } | null;
  loads: ExcerptRendererLoads;
  engine: string | null;
}

interface DiagnosticGate {
  phase: ExcerptRendererPhase;
  release: PromiseWithResolvers<void>;
  reached: PromiseWithResolvers<void>;
}

const logged = withLogCategory("excerpt-image", "renderer");

export class ExcerptRendererDiagnostics {
  #phase: ExcerptRendererPhase | "idle" = "idle";
  #jobActive = false;
  #fileOpen = false;
  #documentOpen = false;
  #renderTaskActive = false;
  #canvas?: HTMLCanvasElement;
  #lastCanvas?: { width: number; height: number };
  #engine: string | null = null;
  readonly #loads: ExcerptRendererLoads = {
    borrowed: 0,
    detached: 0,
    fileOpens: 0,
    documentLoads: 0,
  };
  #gate?: DiagnosticGate;

  snapshot(): ExcerptRendererDiagnosticSnapshot {
    return {
      phase: this.#phase,
      jobActive: this.#jobActive,
      fileOpen: this.#fileOpen,
      documentOpen: this.#documentOpen,
      renderTaskActive: this.#renderTaskActive,
      canvas: this.#canvas
        ? { width: this.#canvas.width, height: this.#canvas.height }
        : null,
      lastCanvas: this.#lastCanvas ? { ...this.#lastCanvas } : null,
      loads: { ...this.#loads },
      engine: this.#engine,
    };
  }

  hold(phase: ExcerptRendererPhase): void {
    if (this.#gate) throw new Error("Excerpt renderer diagnostic gate is busy");
    this.#gate = {
      phase,
      release: Promise.withResolvers<void>(),
      reached: Promise.withResolvers<void>(),
    };
  }

  reached(phase: ExcerptRendererPhase): Promise<void> {
    const gate = this.#gate;
    if (gate?.phase !== phase)
      throw new Error("Excerpt renderer diagnostic gate holds another phase");
    return gate.reached.promise;
  }

  release(): void {
    this.#gate?.release.resolve();
    this.#gate = undefined;
  }

  held(phase: ExcerptRendererPhase): boolean {
    return this.#gate?.phase === phase;
  }

  enter(phase: ExcerptRendererPhase) {
    return Effect.suspend(() => {
      this.#phase = phase;
      const gate = this.#gate;
      if (gate?.phase !== phase) return Effect.void;
      gate.reached.resolve();
      return Effect.promise(() => gate.release.promise);
    });
  }

  leave(phase: ExcerptRendererPhase): void {
    if (this.#phase === phase) this.#phase = "idle";
  }

  job(active: boolean): void {
    this.#jobActive = active;
  }

  file(open: boolean): void {
    this.#fileOpen = open;
  }

  borrowed(): void {
    this.#loads.borrowed++;
  }

  detached(): void {
    this.#loads.detached++;
  }

  openedFile(): void {
    this.#loads.fileOpens++;
  }

  loadedDocument(engine: string): void {
    this.#loads.documentLoads++;
    this.#engine = engine;
  }

  document(open: boolean): void {
    this.#documentOpen = open;
  }

  renderTask(active: boolean): void {
    this.#renderTaskActive = active;
  }

  canvas(canvas?: HTMLCanvasElement): void {
    this.#canvas = canvas;
    if (canvas)
      this.#lastCanvas = { width: canvas.width, height: canvas.height };
  }

  canvasReset(): void {
    if (this.#canvas)
      this.#lastCanvas = {
        width: this.#canvas.width,
        height: this.#canvas.height,
      };
    this.#canvas = undefined;
  }

  close(): void {
    this.release();
    this.#phase = "idle";
    this.#jobActive = false;
    this.#fileOpen = false;
    this.#documentOpen = false;
    this.#renderTaskActive = false;
    this.#canvas = undefined;
  }
}

export class ExcerptRenderer {
  readonly diagnostics = new ExcerptRendererDiagnostics();
  readonly #host;
  #session?: { key: string; document: ExcerptDocument };
  #unusable = false;
  #active = false;

  constructor(host: {
    canvas?: () => HTMLCanvasElement;
    readers?: ExcerptReaderDocuments;
  }) {
    this.#host = host;
  }

  readonly #close = Effect.gen({ self: this }, function* () {
    const session = this.#session;
    if (!session) return;
    yield* Effect.tryPromise({
      try: () => session.document[Symbol.asyncDispose](),
      catch: (cause) =>
        ExcerptImageError.make({
          message: "Excerpt document teardown failed",
          cause,
        }),
    }).pipe(
      Effect.timeout(5_000),
      Effect.catch((error) => {
        const transitionedToUnusable = !this.#unusable;
        this.#unusable = true;
        return Effect.logDebug("Excerpt renderer teardown failed").pipe(
          Effect.annotateLogs({
            error,
            state: "unusable",
            transitionedToUnusable,
          }),
          logged,
        );
      }),
    );
    if (this.#session === session) {
      this.#session = undefined;
      this.diagnostics.document(false);
    }
  });

  readonly release = this.#close.pipe(
    Effect.withSpan("ExcerptRenderer.release"),
  );

  readonly dispose = Effect.gen({ self: this }, function* () {
    this.#unusable = true;
    yield* this.#close;
    this.diagnostics.close();
  });

  render = Effect.fn("ExcerptRenderer.render")(
    (request: ExcerptRequest, engine: ExcerptEngine) =>
      Effect.acquireUseRelease(
        Effect.suspend(() => {
          if (this.#unusable)
            return Effect.fail(
              ExcerptImageError.make({ message: "Excerpt renderer is closed" }),
            );
          if (this.#active)
            return Effect.fail(
              ExcerptImageError.make({ message: "Excerpt renderer is busy" }),
            );
          return Effect.sync(() => {
            this.#active = true;
            this.diagnostics.job(true);
          });
        }),
        () =>
          this.#render(request, engine).pipe(
            Effect.timeout(30_000),
            Effect.onError(() => this.#close),
          ),
        () =>
          Effect.sync(() => {
            this.#active = false;
            this.diagnostics.job(false);
          }),
      ),
    logged,
  );

  readonly #document = Effect.fnUntraced(function* (
    this: ExcerptRenderer,
    request: ExcerptRequest,
    engine: ExcerptEngine,
  ) {
    const file = yield* openExcerptFile(request.pdfPath!);
    this.diagnostics.file(true);
    this.diagnostics.openedFile();
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => this.diagnostics.file(false)),
    );
    const statResult = yield* file.stat;
    const info = pdfStamp(statResult);
    if (
      !Number.isSafeInteger(info.size) ||
      info.size < 0 ||
      info.size > MAX_PDF_BYTES
    )
      return yield* ExcerptImageError.make({
        message: "PDF exceeds excerpt byte limit",
      });
    const key = JSON.stringify([
      engine.id,
      request.sourceScope,
      excerptSourceIdentity(request.source),
      request.libraryID,
      request.attachmentKey,
      request.pdfPath,
      info.size,
      info.mtimeMs,
    ]);
    if (this.#session?.key !== key) {
      yield* this.#close;
      if (this.#unusable)
        return yield* ExcerptImageError.make({
          message: "Excerpt renderer is closed",
        });
      const data = yield* this.diagnostics
        .enter("pdf-reading")
        .pipe(
          Effect.andThen(readBounded(file, info.size + 1)),
          Effect.ensuring(
            Effect.sync(() => this.diagnostics.leave("pdf-reading")),
          ),
        );
      const statResult = yield* file.stat;
      const after = pdfStamp(statResult);
      if (
        data.length !== info.size ||
        after.size !== info.size ||
        after.mtimeMs !== info.mtimeMs
      )
        return yield* ExcerptImageError.make({
          message: "PDF changed while reading",
        });
      const path = request.pdfPath!;
      const bridge = yield* scopedBridge;
      this.diagnostics.document(true);
      this.diagnostics.loadedDocument(engine.id);
      const document = yield* Effect.tryPromise({
        try: (signal) =>
          engine.load(
            {
              key: path,
              name: path,
              read: (readSignal) =>
                bridge.runPromise(
                  this.diagnostics
                    .enter("document-loading")
                    .pipe(Effect.as(data)),
                  { signal: readSignal },
                ),
            },
            { signal },
          ),
        catch: (cause) =>
          ExcerptImageError.make({
            message: "PDF document did not load",
            cause,
          }),
      }).pipe(
        Effect.onError(() =>
          Effect.sync(() => this.diagnostics.document(false)),
        ),
        Effect.ensuring(
          Effect.sync(() => this.diagnostics.leave("document-loading")),
        ),
      );
      this.#session = { key, document };
    }
    return this.#session.document;
  }, Effect.scoped);

  readonly #render = Effect.fnUntraced(function* (
    this: ExcerptRenderer,
    request: ExcerptRequest,
    engine: ExcerptEngine,
  ) {
    const position = request.annotation.position;
    if (
      !request.pdfPath ||
      !(
        (request.annotation.type === "image" &&
          position.kind === "pdf-rects") ||
        (request.annotation.type === "ink" && position.kind === "pdf-ink")
      )
    )
      return yield* ExcerptImageError.make({ message: "Unsupported excerpt" });
    const borrowed = yield* borrowedExcerptPage({
      readers: this.#host.readers,
      path: request.pdfPath,
      pageIndex: position.pageIndex,
    });
    if (borrowed) {
      const image = yield* this.#crop(request, borrowed).pipe(
        Effect.catch((error) =>
          Effect.logDebug(
            "Borrowed reader page did not render; reading the file",
          ).pipe(
            Effect.annotateLogs({ path: request.pdfPath, error }),
            logged,
            Effect.as(null),
          ),
        ),
      );
      if (image && borrowed.current()) {
        this.diagnostics.borrowed();
        return image;
      }
    }
    const pdf = yield* this.#document(request, engine);
    if (this.#unusable)
      return yield* ExcerptImageError.make({
        message: "Excerpt renderer is closed",
      });
    const page = yield* Effect.acquireRelease(
      Effect.tryPromise({
        try: () => pdf.page(position.pageIndex) as Promise<PdfPage | null>,
        catch: (cause) =>
          ExcerptImageError.make({ message: "PDF page did not load", cause }),
      }),
      (page) =>
        Effect.sync(() => {
          page?.cleanup();
        }),
      { interruptible: true },
    );
    if (!page)
      return yield* ExcerptImageError.make({
        message: "Excerpt renderer is closed",
      });
    const image = yield* this.#crop(request, {
      page,
      createCanvas: () => document.createElement("canvas"),
    });
    this.diagnostics.detached();
    return image;
  }, Effect.scoped);

  readonly #crop = Effect.fnUntraced(function* (
    this: ExcerptRenderer,
    request: ExcerptRequest,
    { page, createCanvas }: Pick<BorrowedExcerptCrop, "page" | "createCanvas">,
  ) {
    const rect = excerptBounds(request.annotation);
    const crop = clipExcerptBounds(rect, page.view);
    const bounds = (scale: number) => {
      const viewport = page.getViewport({ scale });
      return viewportBounds(crop, viewport);
    };
    let scale = 4;
    let box = bounds(scale);
    if (!box.every(Number.isFinite) || box[2]! <= 0 || box[3]! <= 0)
      return yield* ExcerptImageError.make({
        message: "Invalid PDF excerpt bounds",
      });
    scale *= Math.min(
      1,
      Math.sqrt(16_777_216 / (box[2]! * box[3]!)),
      8192 / Math.max(box[2]!, box[3]!),
    );
    box = bounds(scale);
    const canvas = yield* Effect.acquireRelease(
      Effect.sync(() => (this.#host.canvas ?? createCanvas)()),
      (canvas) =>
        Effect.sync(() => {
          canvas.width = 0;
          canvas.height = 0;
          this.diagnostics.canvasReset();
        }),
    );
    canvas.width = Math.max(1, Math.floor(box[2]!));
    canvas.height = Math.max(1, Math.floor(box[3]!));
    this.diagnostics.canvas(canvas);
    const context = canvas.getContext("2d", { alpha: false });
    if (!context)
      return yield* ExcerptImageError.make({ message: "Canvas unavailable" });
    const viewport = page.getViewport({
      scale,
      offsetX: -box[0]!,
      offsetY: -box[1]!,
    });
    const task = yield* Effect.acquireRelease(
      Effect.try({
        try: () =>
          page.render({ canvasContext: context, viewport, intent: "display" }),
        catch: (cause) =>
          ExcerptImageError.make({
            message: "PDF page render did not start",
            cause,
          }),
      }),
      (task) =>
        Effect.sync(() => {
          task.cancel();
          this.diagnostics.renderTask(false);
        }),
    );
    this.diagnostics.renderTask(true);
    void task.promise.catch(() => undefined);
    yield* Effect.try({
      try: () => usePromiseScheduling(page, task),
      catch: (cause) =>
        ExcerptImageError.make({
          message: "PDF page render did not start",
          cause,
        }),
    });
    const bridge = yield* scopedBridge;
    if (this.diagnostics.held("page-rendering")) {
      task.onContinue = (continueCallback) => {
        bridge.runAndForget(
          this.diagnostics
            .enter("page-rendering")
            .pipe(Effect.andThen(Effect.sync(continueCallback))),
        );
      };
    } else {
      yield* this.diagnostics.enter("page-rendering");
    }
    yield* Effect.tryPromise({
      try: () => task.promise,
      catch: (cause) =>
        ExcerptImageError.make({ message: "PDF page render failed", cause }),
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => this.diagnostics.leave("page-rendering")),
      ),
    );
    if (task.isBlurredByErrors)
      return yield* ExcerptImageError.make({
        message: "A picture of the excerpt did not decode sharp enough",
      });
    paintInk({ annotation: request.annotation, viewport, context });
    return yield* encodeExcerptImage(canvas);
  }, Effect.scoped);
}
