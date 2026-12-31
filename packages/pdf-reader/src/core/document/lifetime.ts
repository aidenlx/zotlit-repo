import type {
  HeadlessDocument,
  ManagedDocument,
  ReaderDocument,
} from "#/core/document/document.ts";
import type {
  DocumentSource,
  PdfEngine,
  WatchedSource,
} from "#/core/engine/engine.ts";
import type { Emitter } from "#/core/extensions/events.ts";
import type { ReaderHost } from "#/core/host.ts";
import type { ReaderAtoms } from "#/core/state/atoms.ts";
import type {
  NavigateOutcome,
  NavigationTarget,
  ReaderPage,
  ReaderState,
} from "#/core/types.ts";
import type { PageRegistry } from "#/core/viewer/pages.ts";
import type { ReaderViewer } from "#/core/viewer/viewer.ts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import type * as Redacted from "effect/Redacted";
import * as Scope from "effect/Scope";

import { PdfAnchorResolver } from "@zotlit/pdf-structure";
import { AnnotationMode } from "@zotlit/pdfjs/lib";

import { holdDocument } from "#/core/document/document.ts";
import { acquireDocument } from "#/core/engine/acquire.ts";
import { changedRead, PdfLoadError } from "#/core/engine/error.ts";
import { logNow, logTo } from "#/core/internal/log.ts";
import { readerServices, reportFailure } from "#/core/internal/scheduler.ts";
import { PageChars } from "#/core/selection/page-chars.ts";
import { askPassword, fail, loading, ready } from "#/core/state/transitions.ts";
import { SelectionLinks } from "#/core/subpath/legacy-selection.ts";
import { isPainted } from "#/core/viewer/viewer.ts";

export interface Held {
  readonly headless: HeadlessDocument;
  readonly lease: ManagedDocument;
  readonly links: SelectionLinks;
  readonly chars: PageChars;
  readonly passages: PdfAnchorResolver;
  readonly scope: Scope.Closeable;
  readonly drawn: Deferred.Deferred<void>;
  labels: readonly string[] | null;
}

export interface Queued {
  readonly target: NavigationTarget;
  readonly resolve: (outcome: NavigateOutcome) => void;
}

type Failure = NonNullable<ReaderState["failure"]>;

type End = "reloaded" | "disposed" | Failure;

interface LifetimeView<K> {
  theme(): void;
  firstPage(held: Held, kept: K | null): number;
  keptPage(held: Held, kept: K | null): number | null;
  show(held: Held, kept: K | null): Promise<void>;
  resumed(): void;
  closing(): void;
  quiet(): boolean;
}

interface LifetimeOptions<K> {
  readonly engine: PdfEngine;
  readonly source: WatchedSource;
  readonly host: ReaderHost;
  readonly root: HTMLElement;
  readonly deferUntilVisible: boolean;
  readonly atoms: ReaderAtoms;
  readonly emitter: Emitter;
  readonly viewer: ReaderViewer;
  readonly pages: PageRegistry;
  readonly view: LifetimeView<K>;
}

function failureOf(error: PdfLoadError): Failure {
  switch (error.reason) {
    case "pdfjs-data":
    case "unreadable":
    case "changed":
    case "invalid":
    case "too-large":
    case "in-icloud":
    case "engine-disposed":
      return { reason: error.reason, message: error.message };
    default:
      return { reason: "invalid", message: error.message };
  }
}

function pick(
  source: WatchedSource,
  signal: AbortSignal,
  large: boolean,
): Promise<DocumentSource> {
  return source.pick ? source.pick(signal, { large }) : Promise.resolve(source);
}

function promiseOf<A, E>(deferred: Deferred.Deferred<A, E>): Promise<A> {
  return Effect.runPromiseWith(readerServices)(Deferred.await(deferred));
}

async function loadPage(
  document: HeadlessDocument,
  pageIndex: number,
): Promise<void> {
  const page = await document.page(pageIndex).catch(() => null);
  if (!page) return;
  await page
    .getOperatorList({ annotationMode: AnnotationMode.ENABLE_FORMS })
    .then(
      () => page.cleanup(),
      () => {},
    );
}

function isHidden(element: HTMLElement): boolean {
  return element.getClientRects().length === 0;
}

function untilVisible(element: HTMLElement): Effect.Effect<void> {
  return Effect.callback<void>((resume) => {
    const View = element.ownerDocument.defaultView?.IntersectionObserver;
    if (!View) {
      resume(Effect.void);
      return;
    }
    const observer = new View((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        observer.disconnect();
        resume(Effect.void);
      }
    });
    observer.observe(element);
    return Effect.sync(() => observer.disconnect());
  });
}

function untilHidden(element: HTMLElement): Effect.Effect<void> {
  return Effect.callback<void>((resume) => {
    if (isHidden(element)) {
      resume(Effect.void);
      return;
    }
    const View = element.ownerDocument.defaultView?.IntersectionObserver;
    if (!View) return;
    const observer = new View(() => {
      if (isHidden(element)) {
        observer.disconnect();
        resume(Effect.void);
      }
    });
    observer.observe(element);
    return Effect.sync(() => observer.disconnect());
  });
}

export class DocumentLifetime<K> {
  readonly #options: LifetimeOptions<K>;
  readonly #scope = Scope.makeUnsafe();
  readonly #renderWaiters = new Map<
    number,
    Deferred.Deferred<ReaderPage | null>
  >();
  #readyWaiter: Deferred.Deferred<ReaderDocument | null> | null = null;
  #settleWaiter: Deferred.Deferred<void, DOMException> | null = null;
  #session: Fiber.Fiber<void> | null = null;
  #closing: Fiber.Fiber<void> | null = null;
  #current: Held | null = null;
  #password: Redacted.Redacted<string> | undefined = undefined;
  #large = false;
  #queued: Queued | null = null;
  #hadReady = false;
  #disposed = false;

  constructor(options: LifetimeOptions<K>) {
    this.#options = options;
  }

  get current(): Held | null {
    return this.#current;
  }

  get hadReady(): boolean {
    return this.#hadReady;
  }

  open(): void {
    this.#start(this.#open(null, { deferred: this.#deferred() }));
  }

  reload(kept: K | null): void {
    if (this.#disposed) return;
    this.#session?.interruptUnsafe();
    this.#session = null;
    this.#end("reloaded");
    this.#start(this.#open(kept, { deferred: this.#deferred() }));
  }

  fileChanged(): void {
    if (this.#disposed) return;
    this.#password = undefined;
    this.#large = false;
    this.#readFailed(PdfLoadError.make({ reason: "changed" }));
  }

  submitPassword(password: Redacted.Redacted<string>): void {
    if (this.#disposed || this.#status() !== "password") return;
    this.#password = password;
    this.#options.atoms.update(loading);
    this.#start(this.#open(null, { deferred: false }));
  }

  cancelPassword(): void {
    if (this.#disposed || this.#status() !== "password") return;
    this.#password = undefined;
    this.#end({
      reason: "password-cancelled",
      message: "The password prompt was cancelled",
    });
  }

  /** Loads a large file whole after the researcher chose "Load anyway"; a reload of this reader keeps the choice. */
  loadAnyway(): void {
    if (this.#disposed) return;
    const { status, failure } = this.#options.atoms.state.get();
    if (status !== "failed" || failure?.reason !== "too-large") return;
    this.#large = true;
    this.#options.atoms.update(loading);
    this.#start(this.#open(null, { deferred: false }));
  }

  inRange(pageIndex: number): boolean {
    return (
      Number.isInteger(pageIndex) &&
      pageIndex >= 0 &&
      pageIndex < (this.#current?.headless.proxy.numPages ?? 0)
    );
  }

  queue(target: NavigationTarget): Promise<NavigateOutcome> {
    const outcome = Deferred.makeUnsafe<NavigateOutcome>();
    this.#queued?.resolve("superseded");
    this.#queued = {
      target,
      resolve: (value) => Deferred.doneUnsafe(outcome, Exit.succeed(value)),
    };
    return promiseOf(outcome);
  }

  takeQueued(): Queued | null {
    const queued = this.#queued;
    this.#queued = null;
    return queued;
  }

  whenReady(): Promise<ReaderDocument | null> {
    if (this.#disposed) return Promise.resolve(null);
    const status = this.#status();
    if (status === "ready" && this.#current) {
      return Promise.resolve(this.#current.lease.document);
    }
    if (status === "failed") return Promise.resolve(null);
    this.#readyWaiter ??= Deferred.makeUnsafe();
    return promiseOf(this.#readyWaiter);
  }

  whenRendered(pageIndex: number): Promise<ReaderPage | null> {
    if (this.#disposed || this.#status() === "failed") {
      return Promise.resolve(null);
    }
    if (this.#current && !this.inRange(pageIndex)) {
      return Promise.resolve(null);
    }
    const { pages } = this.#options;
    const view = pages.view(pageIndex);
    if (view && isPainted(view)) return Promise.resolve(pages.page(pageIndex));
    let waiter = this.#renderWaiters.get(pageIndex);
    if (!waiter) {
      waiter = Deferred.makeUnsafe();
      this.#renderWaiters.set(pageIndex, waiter);
    }
    return promiseOf(waiter);
  }

  rendered(page: ReaderPage): void {
    if (this.#current) Deferred.doneUnsafe(this.#current.drawn, Exit.void);
    const waiter = this.#renderWaiters.get(page.pageIndex);
    if (waiter) {
      this.#renderWaiters.delete(page.pageIndex);
      Deferred.doneUnsafe(waiter, Exit.succeed(page));
    }
    this.check();
  }

  settled(): Promise<void> {
    this.#settleWaiter ??= Deferred.makeUnsafe();
    const promise = promiseOf(this.#settleWaiter);
    this.check();
    return promise;
  }

  check(): void {
    const waiter = this.#settleWaiter;
    if (!waiter) return;
    if (this.#disposed) {
      this.#settleWaiter = null;
      Deferred.doneUnsafe(
        waiter,
        Exit.fail(new DOMException("The reader was disposed", "AbortError")),
      );
    } else if (this.#settledNow()) {
      this.#settleWaiter = null;
      Deferred.doneUnsafe(waiter, Exit.void);
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#session?.interruptUnsafe();
    this.#session = null;
    this.#end("disposed");
    logNow(
      this.#options.host,
      "document",
      Effect.logDebug("Closed a PDF").pipe(
        Effect.annotateLogs({ source: this.#options.source.key }),
      ),
    );
    Effect.runForkWith(readerServices)(Scope.close(this.#scope, Exit.void));
  }

  #status(): ReaderState["status"] {
    return this.#options.atoms.state.get().status;
  }

  #deferred(): boolean {
    return this.#options.deferUntilVisible && !this.#hadReady;
  }

  #settledNow(): boolean {
    const status = this.#status();
    if (status === "failed" || status === "password") return true;
    if (status !== "ready" || this.#queued) return false;
    return this.#options.view.quiet();
  }

  #start(effect: Effect.Effect<void>): void {
    this.#session?.interruptUnsafe();
    const bounded = reportFailure(effect, (error) => {
      this.#options.host.report(error, { phase: "load" });
      this.#failed(PdfLoadError.make({ reason: "invalid", cause: error }));
    });
    this.#session = Effect.runSyncWith(readerServices)(
      Effect.forkIn(bounded, this.#scope),
    );
  }

  #open(
    kept: K | null,
    options: { readonly deferred: boolean },
  ): Effect.Effect<void> {
    const { engine, source, host, root, viewer, view } = this.#options;
    const password = this.#password;
    const readFailure = Deferred.makeUnsafe<PdfLoadError>();
    const large = this.#large;
    const adopt = Effect.suspend(() => {
      const scope = Scope.forkUnsafe(this.#scope);
      return Effect.gen({ self: this }, function* () {
        const headless = yield* acquireDocument(
          async (signal) =>
            engine.load(await pick(source, signal, large), {
              signal,
              ownerDocument: root.ownerDocument,
              onReadFailure: (error) =>
                Deferred.doneUnsafe(readFailure, Exit.succeed(error)),
              reloadsOnChange: source.watch !== undefined,
              ...(password === undefined ? {} : { password }),
            }),
          {
            disposeFailed: (error) => host.report(error, { phase: "dispose" }),
          },
        );
        const lease = yield* Effect.acquireRelease(
          Effect.sync(() => holdDocument(headless)),
          (lease) => Effect.sync(() => lease.retire()),
        );
        const links = new SelectionLinks(lease.document, host);
        const chars = new PageChars(lease.document);
        const passages = new PdfAnchorResolver({
          pageCount: headless.proxy.numPages,
          page: (pageIndex) =>
            chars.readWithoutKeeping(pageIndex).catch((error: unknown) => {
              host.report(error, { phase: "passage" });
              return null;
            }),
          md5: headless.knownMd5,
          readMd5: () =>
            headless.readMd5().catch((error: unknown) => {
              if (lease.document.current())
                host.report(error, { phase: "passage" });
              return null;
            }),
        });
        const held: Held = {
          headless,
          lease,
          links,
          chars,
          passages,
          scope,
          drawn: Deferred.makeUnsafe(),
          labels: null,
        };
        this.#current = held;
        this.#answerOutOfRange();
        // From here a failed read can leave the reader waiting on pdf.js: for the page labels, the first page, or any later page.
        yield* Effect.forkIn(
          Deferred.await(readFailure).pipe(
            Effect.flatMap((error) =>
              Effect.sync(() => this.#readFailed(error)),
            ),
          ),
          scope,
        );
        return held;
      }).pipe(
        Scope.provide(scope),
        Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause))),
      );
    });
    const show = Effect.gen({ self: this }, function* () {
      // A second reload can interrupt this wait. It must still wait for the same pdf.js destroy.
      if (this.#closing) {
        yield* Fiber.join(this.#closing);
        this.#closing = null;
      }
      const held = yield* adopt.pipe(
        Effect.catch((error: PdfLoadError) =>
          Effect.sync(() => {
            this.#failed(error);
            return null;
          }),
        ),
      );
      if (!held) return;
      yield* Effect.logDebug("Reading the page labels");
      held.labels = yield* Effect.promise(() =>
        held.headless.proxy.getPageLabels().catch(() => null),
      );
      yield* Effect.forkIn(this.#loadWhileHidden(held, kept), held.scope);
      if (isHidden(root)) yield* untilVisible(root);
      const keptIndex = view.keptPage(held, kept);
      const keptPage =
        keptIndex === null
          ? null
          : yield* Effect.promise(() =>
              held.headless.page(keptIndex).catch(() => null),
            );
      yield* Effect.logDebug("Laying out the pages");
      const viewShown = yield* Effect.callback<boolean, PdfLoadError>(
        (resume) => {
          const shown = new AbortController();
          viewer.eventBus.on(
            "pagesinit",
            () => {
              shown.abort();
              if (keptPage) viewer.sizePage(keptPage);
              try {
                const viewSet = view.show(held, kept);
                resume(Effect.promise(() => viewSet.then(() => true)));
              } catch (error) {
                resume(
                  Effect.fail(
                    PdfLoadError.make({ reason: "invalid", cause: error }),
                  ),
                );
              }
            },
            { signal: shown.signal },
          );
          view.theme();
          held.headless.openIn(viewer);
          (viewer.pdfViewer.pagesPromise as Promise<unknown>).catch(
            (cause: unknown) => {
              if (shown.signal.aborted) return;
              shown.abort();
              resume(
                Effect.fail(PdfLoadError.make({ reason: "invalid", cause })),
              );
            },
          );
          return Effect.sync(() => shown.abort());
        },
      ).pipe(
        Effect.catch((error: PdfLoadError) =>
          Effect.logWarning("Could not show a PDF").pipe(
            Effect.annotateLogs({ error }),
            Effect.andThen(
              Effect.sync(() => {
                this.#failed(error);
                return false;
              }),
            ),
          ),
        ),
      );
      if (!viewShown) return;
      this.#ready(held);
      yield* Effect.logDebug("Opened a PDF").pipe(
        Effect.annotateLogs({ pages: held.headless.proxy.numPages }),
      );
    });
    const visible = Effect.logDebug("Waiting until the reader is visible").pipe(
      Effect.andThen(untilVisible(root)),
      Effect.andThen(Effect.logDebug("The reader is visible")),
    );
    return (options.deferred ? Effect.andThen(visible, show) : show).pipe(
      Effect.withLogSpan("open"),
      Effect.annotateLogs({ source: source.key }),
      logTo(host, "document"),
    );
  }

  #loadWhileHidden(held: Held, kept: K | null): Effect.Effect<void> {
    const { root } = this.#options;
    return untilHidden(root).pipe(
      Effect.andThen(
        Effect.raceFirst(
          untilVisible(root),
          Effect.suspend(() => this.#loadHidden(held, kept)),
        ),
      ),
      Effect.forever,
      Effect.raceFirst(Deferred.await(held.drawn)),
    );
  }

  #loadHidden(held: Held, kept: K | null): Effect.Effect<never> {
    const { view, emitter, atoms } = this.#options;
    const { status, pageIndex: current } = atoms.state.get();
    const pageIndex = status === "ready" ? current : view.firstPage(held, kept);
    return Effect.logDebug(
      "Loading the first page while the reader is hidden",
    ).pipe(
      Effect.annotateLogs({ page: pageIndex + 1 }),
      Effect.andThen(Effect.promise(() => loadPage(held.headless, pageIndex))),
      Effect.andThen(Effect.sync(() => emitter.emit("waiting", { pageIndex }))),
      Effect.andThen(Effect.logDebug("The reader waits until it is shown")),
      Effect.andThen(Effect.never),
    );
  }

  #failed(error: PdfLoadError): void {
    if (error.reason === "too-large") this.#large = false;
    if (
      error.reason === "password-required" ||
      error.reason === "password-incorrect"
    ) {
      if (error.reason === "password-incorrect") this.#password = undefined;
      this.#options.atoms.update((state) =>
        askPassword(state, error.reason === "password-incorrect"),
      );
      this.check();
      return;
    }
    this.#end(failureOf(error));
  }

  #readFailed(error: PdfLoadError): void {
    const { host, source } = this.#options;
    if (changedRead(error) && source.watch) {
      logNow(
        host,
        "document",
        Effect.logDebug(
          "A read found the PDF changed, so the reader waits for the source to reload it",
        ).pipe(Effect.annotateLogs({ source: source.key })),
      );
      return;
    }
    // Before ready, the open still waits on pdf.js for the range that failed.
    this.#session?.interruptUnsafe();
    this.#session = null;
    this.#failed(error);
  }

  #ready(held: Held): void {
    const { atoms, emitter, view } = this.#options;
    const { document } = held.lease;
    const first = !this.#hadReady;
    this.#hadReady = true;
    atoms.update(ready);
    view.resumed();
    emitter.emit("ready", { document, first });
    this.#answerReady(document);
    this.check();
    this.settled().then(
      () => held.passages.readMd5(),
      () => {},
    );
  }

  #end(end: End): void {
    const { atoms } = this.#options;
    this.#close();
    if (end === "reloaded") {
      atoms.update(loading);
      return;
    }
    if (end !== "disposed") atoms.update((state) => fail(state, end));
    this.#queued?.resolve("no-document");
    this.#queued = null;
    this.#answerReady(null);
    this.check();
  }

  #close(): void {
    const { atoms, emitter, viewer, pages, view } = this.#options;
    const held = this.#current;
    this.#current = null;
    view.closing();
    if (held) {
      atoms.setDocument(null);
      emitter.emit("document", { document: null });
    }
    viewer.open(null);
    pages.clear();
    const waiters = [...this.#renderWaiters.values()];
    this.#renderWaiters.clear();
    for (const waiter of waiters) {
      Deferred.doneUnsafe(waiter, Exit.succeed(null));
    }
    if (held) {
      this.#closing = Effect.runForkWith(readerServices)(
        Scope.close(held.scope, Exit.void),
      );
    }
  }

  #answerReady(document: ReaderDocument | null): void {
    const waiter = this.#readyWaiter;
    this.#readyWaiter = null;
    if (waiter) Deferred.doneUnsafe(waiter, Exit.succeed(document));
  }

  #answerOutOfRange(): void {
    for (const [pageIndex, waiter] of this.#renderWaiters) {
      if (this.inRange(pageIndex)) continue;
      this.#renderWaiters.delete(pageIndex);
      Deferred.doneUnsafe(waiter, Exit.succeed(null));
    }
  }
}
