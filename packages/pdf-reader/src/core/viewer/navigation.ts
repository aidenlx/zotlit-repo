import type {
  DocumentLifetime,
  Held,
  Queued,
} from "#/core/document/lifetime.ts";
import type { Emitter } from "#/core/extensions/events.ts";
import type { ReaderHost } from "#/core/host.ts";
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
import type { ReaderViewer, ViewArea } from "#/core/viewer/viewer.ts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type * as Fiber from "effect/Fiber";

import type { DurableAnchor, PdfLocator } from "@zotlit/pdf-structure";
import { SpreadMode } from "@zotlit/pdfjs/viewer";

import { logTo } from "#/core/internal/log.ts";
import {
  forkIn,
  latestSlot,
  reportFailure,
  settleIn,
} from "#/core/internal/scheduler.ts";
import { readPosition } from "#/core/persist/position.ts";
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
import { Motion } from "#/core/viewer/motion.ts";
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

interface ResolvedDestination {
  readonly explicit: readonly unknown[];
  readonly pageIndex: number;
}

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
  readonly hostMoved: () => void;
}

export class Navigation {
  readonly #options: NavigationOptions;
  readonly #motion: Motion;
  #held: Held | null = null;
  #initialPending = false;
  readonly #latest = latestSlot();
  #navigating = 0;
  #highlight: Highlight | null = null;
  #landing: Landing | null = null;

  constructor(options: NavigationOptions) {
    this.#options = options;
    this.#motion = new Motion(options.scroller);
    const { pdfViewer, linkService } = options.viewer;
    const scrollPageIntoView = pdfViewer.scrollPageIntoView.bind(pdfViewer);
    pdfViewer.scrollPageIntoView = (params) =>
      this.#motion.run("navigate", () => scrollPageIntoView(params));
    const executeNamedAction = linkService.executeNamedAction.bind(linkService);
    linkService.executeNamedAction = (action) =>
      this.#motion.run("navigate", () => executeNamedAction(action));
    options.viewer.on<{ readonly pageNumber: number }>(
      "pagechanging",
      (event) => this.#pageChanged(event.pageNumber - 1),
    );
  }

  get shown(): boolean {
    return this.#held !== null;
  }

  navigate(target: NavigationTarget): Promise<NavigateOutcome> {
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
      this.#apply(held, target, "navigate"),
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
    if (spread || left)
      atoms.update((state) => intended(state, { spread, zoom: left?.zoom }));
    this.#held = held;
    this.#motion.run("restore", () => {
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

  keptPage(held: Held, kept: ReaderPlace | null): number | null {
    const { first, stored } = this.#start(held, kept);
    return !first && stored && this.#options.lifetime.inRange(stored.pageIndex)
      ? stored.pageIndex
      : null;
  }

  closing(): void {
    this.#held = null;
    this.#initialPending = false;
    this.#latest.release();
    this.leavePassage();
  }

  quiet(): boolean {
    if (this.#navigating > 0 || this.#landing?.flow) return false;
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

  goToDestination(dest: string | readonly unknown[]): void {
    const held = this.#held;
    if (!held) return;
    // The goToDestination of pdf.js focuses the text layer once it is drawn, and that focus scrolls away from a place low on the page.
    void settleIn<NavigateOutcome>(
      held.scope,
      this.#run(held, this.#applyDestination(held, dest, "navigate")),
      { interrupted: "no-document" },
    );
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
    this.#motion.run("user", () => {
      if (spread !== undefined) {
        this.#options.viewer.pdfViewer.spreadMode = SPREADS[spread];
      }
      if (zoom !== undefined) this.#applyZoom(zoom);
    });
  }

  resized(): void {
    const { atoms, viewer, scroller } = this.#options;
    if (!this.#held || scroller.clientHeight === 0) return;
    const { zoom } = atoms.state.get();
    this.#motion.run("restore", () => {
      this.#returnToPlace();
      if (typeof zoom !== "number") this.#applyZoom(zoom);
      // pdf.js draws nothing for a scale that stays the same, also when more pages came into view.
      viewer.pdfViewer.update();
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
    this.#motion.run("user", () => {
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
    this.#motion.run("user", () =>
      this.#options.viewer.pdfViewer.panBy(dx, dy),
    );
  }

  step(direction: "next" | "previous"): boolean {
    const { pdfViewer } = this.#options.viewer;
    return (
      this.#held !== null &&
      this.#motion.run("user", () =>
        direction === "next" ? pdfViewer.nextPage() : pdfViewer.previousPage(),
      )
    );
  }

  kept(): ReaderPlace | null {
    if (!this.#held) return null;
    const { viewer, atoms } = this.#options;
    viewer.refreshLocation();
    const location: ViewArea["location"] | null | undefined =
      viewer.pdfViewer._location;
    if (!location) return null;
    return {
      pageIndex: location.pageNumber - 1,
      left: location.left,
      top: location.top,
      zoom: atoms.state.get().zoom,
    };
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

  /** Obsidian takes an embed far from the view out of its note. The embed comes back with the offset 0 and no scroll event, so pdf.js still has the place. */
  #returnToPlace(): void {
    const { viewer, scroller } = this.#options;
    const location: ViewArea["location"] | null | undefined =
      viewer.pdfViewer._location;
    if (!location || scroller.scrollTop !== 0 || scroller.scrollLeft !== 0)
      return;
    viewer.scrollTo(
      location.pageNumber - 1,
      [null, { name: "XYZ" }, location.left, location.top, null],
      { allowNegativeOffset: true },
    );
  }

  #applyZoom(zoom: ReaderZoom): void {
    const { viewer, scroller } = this.#options;
    viewer.refreshLocation();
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
    const cause = this.#motion.cause();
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
    return this.#apply(held, queued.target, "restore").pipe(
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
    const { viewer, lifetime } = this.#options;
    const { queued, mount, stored } = initial;
    return Effect.gen({ self: this }, function* () {
      if (queued) {
        yield* this.#runQueued(held, queued);
      } else if (mount) {
        yield* this.#run(held, this.#applySubpath(held, mount, "restore"));
      } else if (stored) {
        // A file that changed under the tab can end before the kept page: show its last page.
        const inside = lifetime.inRange(stored.pageIndex);
        this.#motion.run("restore", () =>
          viewer.scrollTo(
            inside ? stored.pageIndex : held.headless.proxy.numPages - 1,
            [
              null,
              { name: "XYZ" },
              inside ? stored.left : null,
              inside ? stored.top : null,
              null,
            ],
            { allowNegativeOffset: true },
          ),
        );
      }
      for (
        let next = lifetime.takeQueued();
        next;
        next = lifetime.takeQueued()
      ) {
        yield* this.#runQueued(held, next);
      }
    });
  }

  #apply(
    held: Held,
    target: NavigationTarget,
    cause: PageChangeCause,
  ): Effect.Effect<NavigateOutcome> {
    const { emitter, hostMoved } = this.#options;
    const moved = Effect.sync(hostMoved);
    if (typeof target !== "string") {
      return this.#run(
        held,
        moved.pipe(Effect.andThen(this.#applyTarget(held, target, cause))),
      );
    }
    const subpath = parseSubpath(target);
    return this.#run(
      held,
      moved.pipe(Effect.andThen(this.#applySubpath(held, subpath, cause))),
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
    cause: PageChangeCause,
  ): Effect.Effect<NavigateOutcome> {
    return Effect.suspend((): Effect.Effect<NavigateOutcome> => {
      const { viewer, lifetime } = this.#options;
      if ("dest" in target) {
        return this.#applyDestination(held, target.dest, cause);
      }
      if (!lifetime.inRange(target.pageIndex)) {
        return Effect.succeed("out-of-range");
      }
      this.#abandonPassageSearch();
      this.#motion.run(cause, () =>
        viewer.scrollTo(target.pageIndex, [
          null,
          { name: "XYZ" },
          null,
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
    cause: PageChangeCause,
  ): Effect.Effect<NavigateOutcome> {
    return Effect.gen({ self: this }, function* () {
      const { viewer, lifetime } = this.#options;
      const destination = pageDestination(subpath);
      const target = highlightOf(subpath);
      let outcome: NavigateOutcome = "shown";
      if (subpath.passage) {
        this.leavePassage();
        this.#findPassage(held, subpath.passage, cause);
      } else if (destination && subpath.page !== null) {
        if (!lifetime.inRange(subpath.page - 1)) return "out-of-range";
        this.leavePassage();
        this.#motion.run(cause, () =>
          viewer.scrollTo(subpath.page! - 1, destination),
        );
        if (target) this.#setHighlight(held, target, cause);
      } else if (subpath.dest !== null) {
        outcome = yield* this.#applyDestination(held, subpath.dest, cause);
      } else {
        const hash = viewerHash(subpath);
        if (hash) {
          this.#motion.run(cause, () => viewer.linkService.setHash(hash));
        }
      }
      return outcome;
    });
  }

  #applyDestination(
    held: Held,
    dest: string | readonly unknown[],
    cause: PageChangeCause,
  ): Effect.Effect<NavigateOutcome> {
    const { viewer, lifetime } = this.#options;
    return Effect.gen({ self: this }, function* () {
      const resolved = yield* this.#destination(held, dest);
      if (!resolved || !lifetime.inRange(resolved.pageIndex)) {
        return "unknown-destination";
      }
      this.#abandonPassageSearch();
      this.#motion.run(cause, () =>
        viewer.scrollTo(resolved.pageIndex, resolved.explicit),
      );
      return "shown";
    });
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
    const { atoms, host, lifetime, shell, viewer } = this.#options;
    const { pageIndex, endPageIndex = pageIndex } = anchor.hint;
    // The open file can have fewer pages than the file of the link.
    const last = held.headless.proxy.numPages - 1;
    this.#motion.run(cause, () =>
      viewer.scrollTo(Math.min(pageIndex, last), PAGE_TOP),
    );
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
    const { atoms, pages, viewer } = this.#options;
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
      if (!view || !isPainted(view))
        this.#motion.run(cause, () => viewer.scrollTo(pageIndex, PAGE_TOP));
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
    const painted = highlight.paintedByPageIndex.get(pageIndex);
    if (painted?.first) {
      const { first, last } = painted;
      const page = pages.view(pageIndex)?.div;
      this.#motion.run(highlight.cause, () => {
        if (page && last) revealPassage(scroller, { first, last, page });
        else revealIn(scroller, first);
      });
    }
    this.#options.lifetime.check();
  }
}
