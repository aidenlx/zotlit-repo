import type {
  DocumentLifetime,
  Held,
  Queued,
} from "#/core/document/lifetime.ts";
import type { Emitter } from "#/core/extensions/events.ts";
import type { ReaderHost } from "#/core/host.ts";
import type { Sides } from "#/core/shell/free-area.ts";
import type { Jump } from "#/core/shell/history.ts";
import type { Shell } from "#/core/shell/shell.ts";
import type { ReaderAtoms } from "#/core/state/atoms.ts";
import type { HighlightTarget, Painted } from "#/core/subpath/apply.ts";
import type { SelectionLinks } from "#/core/subpath/legacy-selection.ts";
import type { Subpath } from "#/core/subpath/parse.ts";
import type { FoundPassage } from "#/core/subpath/passage.ts";
import type {
  NavigateOutcome,
  NavigationTarget,
  PageChangeCause,
  ReaderPage,
  ReaderPlace,
  ReaderState,
  ReaderZoom,
  SurfaceKind,
} from "#/core/types.ts";
import type { PageRegistry } from "#/core/viewer/pages.ts";
import type { ReaderViewer } from "#/core/viewer/viewer.ts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type * as Fiber from "effect/Fiber";

import type { DurableAnchor, PdfLocator } from "@zotlit/pdf-structure";
import { SpreadMode } from "@zotlit/pdfjs/viewer";

import { bringIntoView } from "#/core/find/reveal.ts";
import { logTo } from "#/core/internal/log.ts";
import {
  forkIn,
  latestSlot,
  reportFailure,
  settleIn,
} from "#/core/internal/scheduler.ts";
import { readPosition } from "#/core/persist/position.ts";
import { historyStep } from "#/core/shell/history.ts";
import { intended, turned } from "#/core/state/transitions.ts";
import { clampZoom } from "#/core/state/zoom.ts";
import {
  highlightOf,
  PAGE_TOP,
  pageDestination,
  paintAnnotation,
  paintPassage,
  paintText,
  revealIn,
  revealPassage,
  viewerHash,
} from "#/core/subpath/apply.ts";
import { parseSubpath } from "#/core/subpath/parse.ts";
import {
  besidePassage,
  foundPassage,
  passageMarks,
} from "#/core/subpath/passage.ts";
import { targetOf } from "#/core/viewer/anchor.ts";
import { clientFrame } from "#/core/viewer/client-frame.ts";
import { ColumnReading } from "#/core/viewer/column-reading.ts";
import { ReadingPlace } from "#/core/viewer/place.ts";
import { isPainted } from "#/core/viewer/viewer.ts";

const SPREADS: Readonly<Record<ReaderState["spread"], number>> = {
  none: SpreadMode.NONE,
  odd: SpreadMode.ODD,
  even: SpreadMode.EVEN,
};

interface Spot {
  readonly pageIndex: number;
  readonly left: number;
  readonly top: number;
}

interface Highlight {
  readonly target: HighlightTarget;
  readonly cause: PageChangeCause;
  readonly links: SelectionLinks;
  readonly loading: Fiber.Fiber<void> | null;
  readonly paintedByPageIndex: Map<number, Painted | null>;
  revealed: boolean;
}

interface Landing {
  readonly held: Held;
  readonly cause: PageChangeCause;
  /** Null while the reader looks for it. */
  found: FoundPassage | null;
  flow: Fiber.Fiber<unknown, unknown> | null;
}

const SEARCHING_NOTICE_DELAY = "400 millis";
const READING_LINE = 0.35;

interface ResolvedDestination {
  readonly explicit: readonly unknown[];
  readonly pageIndex: number;
}

export type ArrivesBy = "link" | "history";
type From = Omit<Jump, "time">;
const RESTORE: From = { origin: "history", key: false };
const causeOf = (from: From): PageChangeCause =>
  from.origin === "history" ? "restore" : "navigate";

interface NavigationOptions {
  readonly kind: SurfaceKind;
  readonly host: ReaderHost;
  readonly atoms: ReaderAtoms;
  readonly shell: Shell;
  readonly emitter: Emitter;
  readonly viewer: ReaderViewer;
  readonly pages: PageRegistry;
  readonly scroller: HTMLElement;
  readonly mount: Subpath | null;
  readonly place: ReaderPlace | null;
  readonly lifetime: DocumentLifetime<ReaderPlace>;
  readonly moved: () => void;
  readonly arrives: (by: ArrivesBy) => void;
}

export class Navigation {
  readonly columns: ColumnReading;
  readonly #options: NavigationOptions;
  readonly #place: ReadingPlace;
  #held: Held | null = null;
  #initialPending = false;
  readonly #latest = latestSlot();
  #navigating = 0;
  #highlight: Highlight | null = null;
  #landing: Landing | null = null;
  #previous: Jump | null = null;

  constructor(options: NavigationOptions) {
    this.#options = options;
    this.#place = new ReadingPlace(options);
    this.columns = new ColumnReading(options, this.#place);
    options.viewer.linkService.goToDestination = (dest) =>
      this.goToDestination(dest, { origin: "link", key: false });
    options.viewer.on<{ readonly pageNumber: number }>(
      "pagechanging",
      (event) => this.#pageChanged(event.pageNumber - 1),
    );
  }

  get shown(): boolean {
    return this.#held !== null;
  }

  navigate(
    target: NavigationTarget,
    by: ArrivesBy = "link",
  ): Promise<NavigateOutcome> {
    const { atoms, lifetime } = this.#options;
    if (atoms.state.get().status === "failed") {
      return Promise.resolve("no-document");
    }
    const held = this.#held;
    if (!held || this.#initialPending) {
      const queued = lifetime.queue(target);
      if (this.#initialPending) this.#latest.supersede();
      return queued;
    }
    this.#navigating++;
    return settleIn<NavigateOutcome>(
      held.scope,
      this.#apply(held, target, {
        cause: by === "history" ? "restore" : "navigate",
        by,
      }),
      { interrupted: "no-document" },
    ).finally(() => {
      this.#navigating--;
      lifetime.check();
    });
  }

  begin(held: Held, kept: ReaderPlace | null): Promise<void> {
    const { atoms, viewer, lifetime } = this.#options;
    const queued = lifetime.takeQueued();
    const { saved, left, stored, first } = this.#start(held, kept);
    const spread = saved?.spread;
    if (spread || left || saved?.zoom)
      atoms.update((state) =>
        intended(state, { spread, zoom: left?.zoom ?? saved?.zoom }),
      );
    this.#held = held;
    this.columns.open(held.chars);
    this.#place.scroll("restore", () => {
      viewer.pdfViewer.spreadMode = SPREADS[atoms.state.get().spread];
      this.#applyZoom(atoms.state.get().zoom);
    });
    this.#initialPending = true;
    const initial = this.#applyInitial(held, {
      queued,
      mount: first,
      stored,
    }).pipe(
      Effect.onExit((exit) =>
        Effect.sync(() => {
          if (Exit.isSuccess(exit) || !Cause.hasInterruptsOnly(exit.cause)) {
            this.#initialPending = false;
          }
        }),
      ),
    );
    return settleIn(held.scope, initial, { interrupted: undefined });
  }

  firstPage(held: Held, kept: ReaderPlace | null): number {
    const { first, stored } = this.#start(held, kept);
    const pageIndex =
      first?.page != null ? first.page - 1 : (stored?.pageIndex ?? 0);
    return this.#options.lifetime.inRange(pageIndex) ? pageIndex : 0;
  }

  closing(): void {
    if (this.#options.shell.state.back)
      this.#options.shell.send({ type: "host-moved" });
    this.columns.open(null);
    this.#held = null;
    this.#initialPending = false;
    this.#latest.release();
    this.#place.clear();
    this.leavePassage();
  }

  quiet(): boolean {
    if (this.#navigating > 0 || this.#landing?.flow || this.columns.pending)
      return false;
    const visible = this.#options.viewer.visiblePages();
    const highlight = this.#highlight;
    if (
      highlight &&
      !highlight.revealed &&
      visible.some((view) => view.id - 1 === highlight.target.pageIndex)
    ) {
      return false;
    }
    return visible.every((view) => isPainted(view));
  }

  rendered(page: ReaderPage): void {
    this.#paintHighlight(page);
  }

  clearHighlight(): boolean {
    const highlight = this.#highlight;
    if (!highlight) return false;
    this.#highlight = null;
    highlight.loading?.interruptUnsafe();
    for (const painted of highlight.paintedByPageIndex.values())
      painted?.clear();
    this.#options.lifetime.check();
    return true;
  }

  leavePassage(): void {
    const { atoms } = this.#options;
    const landing = this.#landing;
    this.#landing = null;
    landing?.flow?.interruptUnsafe();
    this.clearHighlight();
    atoms.write(atoms.passageAtom, null);
    this.shellStepped();
    if (landing) this.#options.lifetime.check();
  }

  shellStepped(): void {
    const { atoms, shell } = this.#options;
    const { passage } = shell.state;
    const landing = this.#landing;
    if (passage === "none") {
      atoms.write(atoms.passageAtom, null);
      this.#abandonPassageSearch();
    } else if (!landing) {
      shell.send({ type: "close-passage" });
    } else if (passage === "looking" && landing.found) {
      this.#land(landing, landing.found);
    }
  }

  stepPassage(by: 1 | -1): void {
    const landing = this.#landing;
    if (!landing?.found || landing.found.places.length < 2) return;
    landing.flow?.interruptUnsafe();
    landing.found = besidePassage(landing.found, by);
    this.#follow(landing, this.#showPassage(landing, "navigate"));
  }

  destination(
    dest: string | readonly unknown[],
  ): Promise<ResolvedDestination | null> {
    const held = this.#options.lifetime.current;
    if (!held) return Promise.resolve(null);
    return settleIn(held.scope, this.#destination(held, dest), {
      interrupted: null,
    });
  }

  jump(from: From, move: () => void): boolean {
    const { host, scroller } = this.#options;
    if (
      from.origin === "history" ||
      (!host.history && from.origin !== "link")
    ) {
      this.#previous = null;
      move();
      return false;
    }
    const record = host.history?.capture();
    const { scrollTop, scrollLeft } = scroller;
    const scale = this.scale();
    move();
    const distance =
      scale === this.scale()
        ? Math.hypot(
            scrollTop - scroller.scrollTop,
            scrollLeft - scroller.scrollLeft,
          )
        : Infinity;
    const jump = { ...from, time: performance.now() };
    const step = historyStep(this.#previous, jump, distance);
    if (step === "none") return false;
    this.#previous = jump;
    if (step === "record") record?.();
    return true;
  }

  async goToDestination(
    dest: string | readonly unknown[],
    from: From,
  ): Promise<void> {
    const held = this.#held;
    if (!held) return;
    // The goToDestination of pdf.js focuses the text layer once it is drawn, and that focus scrolls away from a place low on the page.
    await settleIn<NavigateOutcome>(
      held.scope,
      this.#run(held, this.#applyDestination(held, dest, from)),
      { interrupted: "no-document" },
    );
  }

  goToPlace(
    place: {
      readonly pageIndex: number;
      readonly top?: number;
      readonly left?: number;
    },
    from: From,
  ): void {
    const held = this.#held;
    if (!held) return;
    void settleIn<NavigateOutcome>(
      held.scope,
      this.#run(held, this.#applyTarget(held, place, from)),
      { interrupted: "no-document" },
    );
  }

  scrollCause(): PageChangeCause {
    return this.#place.cause();
  }

  runAction(action: string): void {
    if (this.#held) this.#options.viewer.linkService.executeNamedAction(action);
  }

  set(view: {
    readonly spread?: ReaderState["spread"] | undefined;
    readonly zoom?: ReaderZoom | undefined;
  }): void {
    if (!this.#held) return;
    const { spread, zoom } = view;
    this.#place.hold("user", () => {
      if (spread !== undefined) {
        this.#options.viewer.pdfViewer.spreadMode = SPREADS[spread];
      }
      if (zoom !== undefined) this.#applyZoom(zoom);
    });
  }

  resized({
    fit,
    paper,
  }: {
    readonly fit: boolean;
    readonly paper: Sides | null;
  }): void {
    if (!this.#held) return;
    const { atoms, viewer } = this.#options;
    const { zoom } = atoms.state.get();
    const resize = () => {
      this.#place.holdAfterResize(() => {
        if (fit && typeof zoom !== "number" && zoom !== "column")
          this.#applyZoom(zoom);
      });
      if (fit && zoom === "column") this.columns.resize();
    };
    if (paper && fit && typeof zoom !== "number")
      this.#keepReadingLine(paper, resize);
    else resize();
    // pdf.js draws nothing for a scale that stays the same, also when more pages came into view.
    viewer.pdfViewer.update();
  }

  bringIntoView(paper: Sides, element: Element, panel: Element | null): void {
    this.#place.scroll("navigate", () =>
      bringIntoView(this.#options.scroller, element, { paper, panel }),
    );
  }

  scrollDown(by: number): void {
    this.#place.scroll("restore", () => {
      this.#options.scroller.scrollTop += by;
    });
  }

  /** pdf.js keeps the upper edge of the pane, and the eye is lower. */
  #keepReadingLine(paper: Sides, change: () => void): void {
    const { scroller, viewer } = this.#options;
    const eye = paper.top + (paper.bottom - paper.top) * READING_LINE;
    const page = viewer
      .visiblePages()
      .map(({ div }) => ({ div, box: div.getBoundingClientRect() }))
      .find(({ box }) => box.top <= eye && box.bottom > eye);
    const atTop = scroller.scrollTop === 0;
    change();
    if (!page || atTop) return;
    const { div, box } = page;
    const now = div.getBoundingClientRect();
    const line = now.top + ((eye - box.top) / box.height) * now.height;
    this.#place.scroll("restore", () => {
      scroller.scrollTop += (line - eye) / clientFrame(scroller).scale;
    });
  }

  scale(): number {
    return this.#options.viewer.pdfViewer.currentScale;
  }

  zoomBy(change: {
    readonly steps?: number;
    readonly scaleFactor?: number;
    readonly origin: readonly [number, number];
    readonly pan?: readonly [number, number];
    readonly drawingDelay?: number;
  }): void {
    const { viewer, scroller } = this.#options;
    const { pdfViewer } = viewer;
    if (this.columns.active) {
      this.columns.clear();
      this.#options.atoms.update((state) =>
        intended(state, { zoom: this.scale() }),
      );
    }
    this.#place.scroll("user", () => {
      const box = scroller.getBoundingClientRect();
      const [top, left] = pdfViewer.containerTopLeft as [number, number];
      viewer.refreshLocation();
      pdfViewer.updateScale({
        steps: change.steps,
        scaleFactor: change.scaleFactor,
        origin: [
          change.origin[0] - box.left + left,
          change.origin[1] - box.top + top,
        ],
        pan: change.pan ? [...change.pan] : undefined,
        drawingDelay: change.drawingDelay,
      });
    });
  }

  pan(dx: number, dy: number): void {
    this.#place.scroll("user", () =>
      this.#options.viewer.pdfViewer.panBy(dx, dy),
    );
  }

  scrollBy(pixels: number): void {
    this.#place.scroll("user", () =>
      this.#options.scroller.scrollBy({ top: pixels, behavior: "instant" }),
    );
  }

  step(direction: "next" | "previous"): boolean {
    const { pdfViewer } = this.#options.viewer;
    return (
      this.#held !== null &&
      this.#place.turn("user", () =>
        direction === "next" ? pdfViewer.nextPage() : pdfViewer.previousPage(),
      )
    );
  }

  kept(): ReaderPlace | null {
    this.takeScroll();
    const point = this.#held && this.#place.point();
    if (!point) return null;
    const { pageIndex, left, top } = point;
    return { pageIndex, left, top, zoom: this.#options.atoms.state.get().zoom };
  }

  takeScroll(): void {
    if (this.#held) this.#place.takeScroll();
  }

  #start(held: Held, kept: ReaderPlace | null) {
    const { kind, host, mount, place, lifetime } = this.#options;
    const saved =
      kept === null && kind === "view"
        ? readPosition(host, held.lease.document.fingerprint)
        : null;
    const returned = lifetime.hadReady ? null : place;
    const left = kept ?? returned;
    const stored: Spot | null = left ?? saved;
    const first = lifetime.hadReady || returned ? null : mount;
    return { saved, left, stored, first };
  }

  #applyZoom(zoom: ReaderZoom): void {
    const { viewer, scroller } = this.#options;
    if (zoom === "column") {
      const point = this.#place.point();
      this.columns.go(
        point ?? { pageIndex: this.#options.atoms.state.get().pageIndex },
      );
      return;
    }
    this.columns.clear();
    if (typeof zoom === "number") {
      viewer.pdfViewer.currentScale = clampZoom(zoom);
    } else if (scroller.clientWidth > 0) {
      viewer.pdfViewer.currentScaleValue = zoom;
    }
  }

  #pageChanged(pageIndex: number): void {
    const { atoms, emitter, lifetime } = this.#options;
    const state = atoms.state.get();
    if (state.pageIndex === pageIndex) return;
    const cause = this.#place.cause();
    atoms.update((current) =>
      turned(current, pageIndex, lifetime.current?.labels ?? null),
    );
    emitter.emit("page-change", {
      pageIndex,
      previous: state.pageIndex,
      cause,
    });
    lifetime.check();
  }

  #destination(
    held: Held,
    dest: string | readonly unknown[],
  ): Effect.Effect<ResolvedDestination | null> {
    const { proxy } = held.headless;
    return Effect.gen(function* () {
      const explicit: unknown =
        typeof dest === "string"
          ? yield* Effect.promise(() =>
              proxy.getDestination(dest).catch(() => null),
            )
          : dest;
      if (!Array.isArray(explicit)) return null;
      const [reference] = explicit as readonly unknown[];
      let pageIndex: number | null = null;
      if (Number.isInteger(reference)) {
        pageIndex = reference as number;
      } else if (typeof reference === "object" && reference !== null) {
        pageIndex = yield* Effect.promise(() =>
          proxy
            .getPageIndex(reference as Parameters<typeof proxy.getPageIndex>[0])
            .catch(() => null),
        );
      }
      if (pageIndex === null) return null;
      return { explicit: explicit as readonly unknown[], pageIndex };
    });
  }

  #run(
    held: Held,
    navigation: Effect.Effect<NavigateOutcome>,
  ): Effect.Effect<NavigateOutcome> {
    return this.#latest.join(held.scope, navigation);
  }

  #runQueued(held: Held, queued: Queued): Effect.Effect<void> {
    return this.#apply(held, queued.target, {
      cause: "restore",
      by:
        typeof queued.target === "object" && "place" in queued.target
          ? "history"
          : "link",
    }).pipe(
      Effect.onExit((exit) =>
        Effect.sync(() =>
          queued.resolve(Exit.isSuccess(exit) ? exit.value : "no-document"),
        ),
      ),
    );
  }

  #applyInitial(
    held: Held,
    initial: {
      readonly queued: Queued | null;
      readonly mount: Subpath | null;
      readonly stored: Spot | null;
    },
  ): Effect.Effect<void> {
    const { lifetime } = this.#options;
    const { queued, mount, stored } = initial;
    return Effect.gen({ self: this }, function* () {
      if (queued) {
        yield* this.#runQueued(held, queued);
      } else if (mount) {
        yield* this.#run(held, this.#applySubpath(held, mount, RESTORE));
      } else if (stored) this.#restore(held, stored);
      for (
        let next = lifetime.takeQueued();
        next;
        next = lifetime.takeQueued()
      ) {
        yield* this.#runQueued(held, next);
      }
    });
  }

  #restore(held: Held, stored: Spot): void {
    if (!this.#options.lifetime.inRange(stored.pageIndex))
      this.#jump("restore", held.headless.proxy.numPages - 1, [
        null,
        { name: "XYZ" },
      ]);
    else {
      this.#place.restore(stored);
      this.columns.go(stored);
    }
  }

  #apply(
    held: Held,
    target: NavigationTarget,
    { cause, by }: { readonly cause: PageChangeCause; readonly by: ArrivesBy },
  ): Effect.Effect<NavigateOutcome> {
    const { emitter, arrives } = this.#options;
    const from: From =
      cause === "restore" ? RESTORE : { origin: "extension", key: false };
    const moved = Effect.sync(() => arrives(by));
    if (typeof target !== "string") {
      return this.#run(
        held,
        moved.pipe(Effect.andThen(this.#applyTarget(held, target, from))),
      );
    }
    const subpath = parseSubpath(target);
    return this.#run(
      held,
      moved.pipe(Effect.andThen(this.#applySubpath(held, subpath, from))),
    ).pipe(
      Effect.tap((outcome) =>
        Effect.sync(() => {
          if (outcome === "shown") emitter.emit("subpath", { subpath });
        }),
      ),
    );
  }

  #applyTarget(
    held: Held,
    target: Exclude<NavigationTarget, string>,
    from: From,
  ): Effect.Effect<NavigateOutcome> {
    return Effect.suspend((): Effect.Effect<NavigateOutcome> => {
      const { lifetime } = this.#options;
      if ("dest" in target) {
        return this.#applyDestination(held, target.dest, from);
      }
      if ("place" in target) {
        this.#previous = null;
        this.leavePassage();
        const { place } = target;
        this.#options.atoms.update((state) =>
          intended(state, { zoom: place.zoom }),
        );
        this.#place.scroll("restore", () => this.#applyZoom(place.zoom));
        this.#restore(held, place);
        this.#options.emitter.emit("subpath", {
          subpath: parseSubpath(`#page=${place.pageIndex + 1}`),
        });
        return Effect.succeed("shown");
      }
      if (!lifetime.inRange(target.pageIndex)) {
        return Effect.succeed("out-of-range");
      }
      this.#abandonPassageSearch();
      this.jump(target.continuation ? RESTORE : from, () =>
        this.#jump(causeOf(from), target.pageIndex, [
          null,
          { name: "XYZ" },
          target.left ?? null,
          target.top ?? null,
          null,
        ]),
      );
      return Effect.succeed("shown");
    });
  }

  #applySubpath(
    held: Held,
    subpath: Subpath,
    from: From,
  ): Effect.Effect<NavigateOutcome> {
    return Effect.gen({ self: this }, function* () {
      const { viewer, lifetime } = this.#options;
      const cause = causeOf(from);
      const destination = pageDestination(subpath);
      const target = highlightOf(subpath);
      let outcome: NavigateOutcome = "shown";
      if (subpath.passage) {
        this.leavePassage();
        const passage = subpath.passage;
        this.jump(from, () => this.#findPassage(held, passage, cause));
      } else if (destination && subpath.page !== null) {
        if (!lifetime.inRange(subpath.page - 1)) return "out-of-range";
        this.leavePassage();
        const pageIndex = subpath.page - 1;
        this.jump(from, () => this.#jump(cause, pageIndex, destination));
        if (target) this.#setHighlight(held, target, cause);
      } else if (subpath.dest !== null) {
        outcome = yield* this.#applyDestination(held, subpath.dest, from);
      } else {
        const hash = viewerHash(subpath);
        if (hash) {
          this.#place.letJump(cause, () => viewer.linkService.setHash(hash));
        }
      }
      return outcome;
    });
  }

  #applyDestination(
    held: Held,
    dest: string | readonly unknown[],
    from: From,
  ): Effect.Effect<NavigateOutcome> {
    const { lifetime } = this.#options;
    return Effect.gen({ self: this }, function* () {
      const resolved = yield* this.#destination(held, dest);
      if (!resolved || !lifetime.inRange(resolved.pageIndex)) {
        return "unknown-destination";
      }
      this.#abandonPassageSearch();
      const source = from.origin === "link" ? this.kept() : null;
      const { pageIndex, explicit } = resolved;
      const moved = this.jump(from, () =>
        this.#jump(causeOf(from), pageIndex, explicit),
      );
      if (moved && source) {
        const target = targetOf(pageIndex, explicit);
        if (target)
          this.#options.shell.send({
            type: "follow-link",
            link: { source, target },
          });
      }
      return "shown";
    });
  }

  #jump(
    cause: PageChangeCause,
    pageIndex: number,
    destination: readonly unknown[],
  ): void {
    this.#place.jump(cause, pageIndex, destination);
    if (this.columns.active)
      this.columns.go(this.#place.point() ?? { pageIndex });
  }

  /** A person who goes to another place is not taken back when the search ends. */
  #abandonPassageSearch(): void {
    if (this.#landing?.found === null) this.leavePassage();
  }

  #findPassage(
    held: Held,
    anchor: DurableAnchor<PdfLocator>,
    cause: PageChangeCause,
  ): void {
    const { atoms, host, lifetime, shell } = this.#options;
    const { pageIndex, endPageIndex = pageIndex } = anchor.hint;
    // The open file can have fewer pages than the file of the link.
    const last = held.headless.proxy.numPages - 1;
    this.#jump(cause, Math.min(pageIndex, last), PAGE_TOP);
    for (const hinted of new Set([pageIndex, endPageIndex]))
      if (lifetime.inRange(hinted)) held.chars.load(hinted).catch(() => {});
    const landing: Landing = { held, cause, found: null, flow: null };
    this.#landing = landing;
    shell.send({ type: "link-arrives" });
    const searching = Effect.sleep(SEARCHING_NOTICE_DELAY).pipe(
      Effect.andThen(
        Effect.sync(() =>
          atoms.write(atoms.passageAtom, { kind: "searching" }),
        ),
      ),
      Effect.andThen(Effect.never),
    );
    const search = Effect.promise((signal) =>
      held.passages.resolve(anchor, { signal }),
    ).pipe(
      Effect.tap((resolution) =>
        Effect.logDebug("Looked for the passage of a link").pipe(
          Effect.annotateLogs({
            page: pageIndex + 1,
            status: resolution.status,
          }),
        ),
      ),
      Effect.withLogSpan("passage"),
      logTo(host, "subpath"),
    );
    this.#follow(
      landing,
      Effect.raceFirst(search, searching).pipe(
        Effect.tap((resolution) =>
          Effect.sync(() => {
            landing.found = foundPassage(anchor, resolution, last + 1);
            this.#land(landing, landing.found);
          }),
        ),
      ),
    );
  }

  #land(landing: Landing, { places, notice }: FoundPassage): void {
    const { shell } = this.#options;
    const taken = shell.send(
      places.length > 0
        ? { type: "passage-found", told: notice !== null }
        : { type: "passage-missing" },
    );
    if (taken && this.#landing === landing)
      this.#follow(landing, this.#showPassage(landing, landing.cause));
  }

  #follow(landing: Landing, flow: Effect.Effect<unknown>): void {
    const { host, lifetime } = this.#options;
    forkIn(
      landing.held.scope,
      Effect.withFiber((self) => {
        landing.flow = self;
        return reportFailure(flow, (error) => {
          host.report(error, { phase: "passage" });
          if (this.#landing !== landing) return;
          this.#landing = null;
          this.shellStepped();
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              if (landing.flow !== self) return;
              landing.flow = null;
              lifetime.check();
            }),
          ),
        );
      }),
    );
  }

  #showPassage(
    { held, found }: Landing,
    cause: PageChangeCause,
  ): Effect.Effect<void> {
    const { atoms, pages } = this.#options;
    return Effect.gen({ self: this }, function* () {
      if (!found) return;
      const place = found.places[found.current];
      const pageIndexes = [
        ...new Set(place?.map(({ pageIndex }) => pageIndex)),
      ];
      yield* Effect.forEach(
        pageIndexes,
        (page) => Effect.promise(() => held.chars.load(page)),
        { concurrency: 2 },
      );
      atoms.write(atoms.passageAtom, found.notice);
      if (!place) return;
      this.clearHighlight();
      const [{ pageIndex }] = place;
      const view = pages.view(pageIndex);
      if (!view || !isPainted(view)) this.#jump(cause, pageIndex, PAGE_TOP);
      const marks = passageMarks(place, (page) => held.chars.get(page) ?? []);
      this.#setHighlight(held, { kind: "passage", pageIndex, marks }, cause);
    });
  }

  #setHighlight(
    held: Held,
    target: HighlightTarget,
    cause: PageChangeCause,
  ): void {
    const { links } = held;
    this.#highlight = {
      target,
      cause,
      links,
      loading:
        target.kind === "text"
          ? forkIn(
              held.scope,
              Effect.promise(() => links.load(target.pageIndex)).pipe(
                Effect.andThen(
                  Effect.sync(() => this.#paintIfShown(target.pageIndex)),
                ),
              ),
            )
          : null,
      paintedByPageIndex: new Map(),
      revealed: false,
    };
    const pageIndexes =
      target.kind === "passage" ? target.marks.keys() : [target.pageIndex];
    for (const pageIndex of pageIndexes) this.#paintIfShown(pageIndex);
  }

  #paintIfShown(pageIndex: number): void {
    const { pages } = this.#options;
    const page = pages.page(pageIndex);
    const view = pages.view(pageIndex);
    if (page && view && isPainted(view)) this.#paintHighlight(page);
  }

  #paintHighlight(page: ReaderPage): void {
    const highlight = this.#highlight;
    const view = this.#options.pages.view(page.pageIndex);
    if (!highlight || !view) return;
    const { target, paintedByPageIndex: painted } = highlight;
    const { pageIndex } = page;
    if (target.kind === "passage") {
      const marks = target.marks.get(pageIndex);
      if (marks && !painted.has(pageIndex))
        painted.set(pageIndex, paintPassage(page, marks));
      if (pageIndex === target.pageIndex) this.#reveal(highlight);
      return;
    }
    if (pageIndex !== target.pageIndex) return;
    if (target.kind === "text") {
      const { links } = highlight;
      if (!links.loaded(pageIndex)) return;
      painted.get(pageIndex)?.clear();
      const range = links.forkRange(view, target.range);
      painted.set(pageIndex, range ? paintText(view, range) : null);
      this.#reveal(highlight);
      return;
    }
    if (painted.get(pageIndex)) return;
    paintAnnotation(page, view, target.id).then(
      (result) => {
        if (this.#highlight !== highlight) {
          result?.clear();
          return;
        }
        painted.set(pageIndex, result);
        this.#reveal(highlight);
      },
      (error: unknown) => {
        if (this.#highlight !== highlight) return;
        this.#options.host.report(error, { phase: "highlight" });
        this.#reveal(highlight);
      },
    );
  }

  #reveal(highlight: Highlight): void {
    if (highlight.revealed) return;
    highlight.revealed = true;
    const { scroller, pages } = this.#options;
    const { pageIndex } = highlight.target;
    const target = highlight.paintedByPageIndex.get(pageIndex)?.target;
    if (target) {
      const { first, last } = target;
      const page = pages.view(pageIndex)?.div;
      this.#place.scroll(highlight.cause, () => {
        if (page && last) revealPassage(scroller, { first, last, page });
        else revealIn(scroller, first);
      });
      this.columns.target(pageIndex, first);
    }
    this.#options.lifetime.check();
  }
}
