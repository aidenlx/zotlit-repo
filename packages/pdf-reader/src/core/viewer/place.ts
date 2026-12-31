import type { PageChangeCause } from "#/core/types.ts";
import type { Anchor, Offset, PagePoint, Sheet } from "#/core/viewer/anchor.ts";
import type {
  Destination,
  PageView,
  ReaderViewer,
} from "#/core/viewer/viewer.ts";

import {
  anchorAt,
  inside,
  offsetIn,
  pointAt,
  targetOf,
} from "#/core/viewer/anchor.ts";

type ScrollPageIntoView = ReaderViewer["pdfViewer"]["scrollPageIntoView"];

interface Settled extends Offset {
  readonly cause: PageChangeCause;
  readonly width: number;
  readonly height: number;
}

interface Running {
  readonly cause: PageChangeCause;
  readonly scrollInstead: (() => void) | null;
}

function sheetOf(view: PageView): Sheet {
  return { viewport: view.viewport, loaded: view.pdfPage !== null };
}

function cornerOf({ div }: PageView): Offset {
  return {
    left: div.offsetLeft + div.clientLeft,
    top: div.offsetTop + div.clientTop,
  };
}

export class ReadingPlace {
  readonly #viewer: ReaderViewer;
  readonly #scroller: HTMLElement;
  readonly #moved: () => void;
  readonly #scrollPageIntoView: ScrollPageIntoView;
  #anchor: Anchor | null = null;
  #settled: Settled | null = null;
  #requestedOffset: Offset = { left: 0, top: 0 };
  #running: Running | null = null;
  readonly #unsized = new Map<object, () => void>();
  #allLoaded = false;

  constructor({
    viewer,
    scroller,
    moved,
  }: {
    readonly viewer: ReaderViewer;
    readonly scroller: HTMLElement;
    readonly moved: () => void;
  }) {
    this.#viewer = viewer;
    this.#scroller = scroller;
    this.#moved = moved;
    const { pdfViewer, linkService } = viewer;
    const renderingQueue = pdfViewer.renderingQueue!;
    const renderView = renderingQueue.renderView.bind(renderingQueue);
    renderingQueue.renderView = (view) => {
      this.#size([view]);
      return renderView(view);
    };
    this.#scrollPageIntoView = pdfViewer.scrollPageIntoView.bind(pdfViewer);
    pdfViewer.scrollPageIntoView = (params) => {
      const scrollInstead = this.#running?.scrollInstead;
      if (scrollInstead) scrollInstead();
      else this.#scrollTo("navigate", params);
    };
    const executeNamedAction = linkService.executeNamedAction.bind(linkService);
    linkService.executeNamedAction = (action) =>
      this.turn("navigate", () => executeNamedAction(action));
    viewer.on("pagesinit", () => this.#followSizes());
    viewer.on("pagesloaded", () => {
      this.#allLoaded = true;
      this.#size([...this.#unsized.keys()]);
    });
    viewer.on("updateviewarea", () => this.takeScroll());
  }

  cause(): PageChangeCause {
    if (this.#running) return this.#running.cause;
    return this.#settled && this.#isAtClamped(this.#settled)
      ? this.#settled.cause
      : "user";
  }

  point(): PagePoint | null {
    const anchor = this.#anchor;
    if (!anchor || anchor.kind === "point") return anchor;
    const view = this.#viewer.pageView(anchor.pageIndex);
    if (!view || !this.#isScaled()) return null;
    const sheet = sheetOf(view);
    return pointAt(anchor.pageIndex, sheet, offsetIn(anchor, sheet));
  }

  clear(): void {
    this.#unsized.clear();
    this.#anchor = null;
    this.#settled = null;
  }

  takeScroll(): void {
    const view = this.#isScrolled() ? this.#firstLoadedView() : null;
    if (!view) return;
    this.#take(view);
    this.#record("user");
    this.#moved();
  }

  scroll<A>(cause: PageChangeCause, scroll: () => A): A {
    return this.#run({ cause, scrollInstead: null }, scroll, () =>
      this.#take(this.#firstLoadedView()),
    );
  }

  letJump<A>(cause: PageChangeCause, jump: () => A): A {
    return this.#run({ cause, scrollInstead: null }, jump, () => {});
  }

  /** pdf.js puts the page that it turns to at the top of the view, also before it loads that page. */
  turn<A>(cause: PageChangeCause, turn: () => A): A {
    const viewer = this.#viewer;
    return this.#run({ cause, scrollInstead: null }, turn, () =>
      this.#take(viewer.pageView(viewer.pdfViewer.currentPageNumber - 1)),
    );
  }

  jump(
    cause: PageChangeCause,
    pageIndex: number,
    destination: Destination,
  ): void {
    this.#scrollTo(cause, {
      pageNumber: pageIndex + 1,
      destArray: [...destination],
    });
  }

  restore({ pageIndex, left, top }: Omit<PagePoint, "kind">): void {
    this.#scrollTo(
      "restore",
      {
        pageNumber: pageIndex + 1,
        destArray: [null, { name: "XYZ" }, left, top, null],
      },
      { kind: "point", pageIndex, left, top },
    );
  }

  hold<A>(cause: PageChangeCause, change: () => A): A {
    // pdf.js follows a scroll in the next frame. Follow it now, so that the page and the place of that scroll are set before the change.
    if (this.#isScrolled()) this.#viewer.pdfViewer.update();
    return this.#hold(cause, change);
  }

  holdAfterResize<A>(change: () => A): A {
    return this.#hold("restore", change);
  }

  zoom(from: Offset, to: Offset, change: () => void): void {
    const near = this.#nearestSheetPoint(from);
    if (!near) return;
    const { view, offset, gap } = near;
    const anchor = anchorAt(view.id - 1, sheetOf(view), offset);
    const inView = { left: to.left - gap.left, top: to.top - gap.top };
    const scroll = () => this.#scrollAnchorTo(anchor, inView);
    this.#run({ cause: "user", scrollInstead: scroll }, change, () => {
      scroll();
      this.#take(this.#firstLoadedView());
    });
  }

  #hold<A>(cause: PageChangeCause, change: () => A): A {
    const show = () => this.#show();
    return this.#run({ cause, scrollInstead: show }, change, show);
  }

  #run<A>(running: Running, act: () => A, settle: () => void): A {
    if (this.#running) return act();
    const before = this.#anchor;
    this.#running = running;
    try {
      return act();
    } finally {
      settle();
      this.#running = null;
      this.#record(running.cause);
      if (this.#anchor !== before) this.#moved();
    }
  }

  #scrollTo(
    cause: PageChangeCause,
    params: Parameters<ScrollPageIntoView>[0],
    anchor = params.destArray
      ? targetOf(params.pageNumber - 1, params.destArray)
      : null,
  ): void {
    const scroll = () => this.#scrollPageIntoView(params);
    if (!anchor) {
      this.turn(cause, scroll);
      return;
    }
    this.letJump(cause, () => {
      scroll();
      this.#anchor = anchor;
      this.#show();
    });
  }

  /** pdf.js loads the pages of a file that it holds whole one by one. A page gets its size before its draw, and the other pages get theirs together: one layout, and no correction later, under a scroll of the person. */
  #followSizes(): void {
    const viewer = this.#viewer;
    this.#allLoaded = false;
    for (let index = 0; index < viewer.pageCount(); index++) {
      const view = viewer.pageView(index)!;
      const setPdfPage = view.setPdfPage.bind(view);
      view.setPdfPage = (page) => {
        this.#unsized.set(view, () => {
          setPdfPage(page);
          // pdf.js limits the pixels of a canvas in `update`, which ran with the size of page 1.
          view.update({});
        });
        if (this.#allLoaded) this.#size([view]);
      };
    }
  }

  #size(views: readonly object[]): void {
    const sizes = views.flatMap((view) => this.#unsized.get(view) ?? []);
    if (sizes.length === 0) return;
    for (const view of views) this.#unsized.delete(view);
    this.hold(this.cause(), () => {
      for (const size of sizes) size();
    });
  }

  #firstLoadedView(): PageView | null {
    const views = this.#viewer.visiblePages().toSorted((a, b) => a.id - b.id);
    return views.find((view) => view.pdfPage !== null) ?? views[0] ?? null;
  }

  #nearestSheetPoint(place: Offset): {
    readonly view: PageView;
    readonly offset: Offset;
    readonly gap: Offset;
  } | null {
    const scrolled = this.#unroundedOffset();
    const points = this.#viewer.visiblePages().map((view) => {
      const corner = cornerOf(view);
      const left = scrolled.left + place.left - corner.left;
      const top = scrolled.top + place.top - corner.top;
      const offset = {
        left: inside(left, view.viewport.width),
        top: inside(top, view.viewport.height),
      };
      const gap = { left: left - offset.left, top: top - offset.top };
      return {
        view,
        offset,
        gap,
        away: Math.hypot(gap.left, gap.top),
      };
    });
    return points.toSorted((a, b) => a.away - b.away)[0] ?? null;
  }

  #take(view: PageView | null): void {
    if (!view) return;
    const scrolled = this.#unroundedOffset();
    const corner = cornerOf(view);
    this.#anchor = anchorAt(view.id - 1, sheetOf(view), {
      left: scrolled.left - corner.left,
      top: scrolled.top - corner.top,
    });
  }

  #show(): void {
    if (this.#anchor)
      this.#anchor = this.#scrollAnchorTo(this.#anchor, { left: 0, top: 0 });
  }

  #scrollAnchorTo(anchor: Anchor, inView: Offset): Anchor {
    const view = this.#viewer.pageView(anchor.pageIndex);
    if (!view || this.#isHidden() || !this.#isScaled()) return anchor;
    const sheet = sheetOf(view);
    const offset = offsetIn(anchor, sheet);
    if (!sheet.loaded) this.#viewer.loadPage(view);
    const corner = cornerOf(view);
    this.#requestedOffset = {
      left: corner.left + offset.left - inView.left,
      top: corner.top + offset.top - inView.top,
    };
    if (!this.#isAt(this.#requestedOffset))
      this.#scroller.scrollTo({
        ...this.#requestedOffset,
        behavior: "instant",
      });
    return sheet.loaded && anchor.kind !== "point"
      ? pointAt(anchor.pageIndex, sheet, offset)
      : anchor;
  }

  /** The browser keeps a rounded scroll offset. WebKit cuts it to a whole CSS pixel, so it can be almost 1 px off. */
  #unroundedOffset(): Offset {
    const { scrollLeft, scrollTop } = this.#scroller;
    const { left, top } = this.#requestedOffset;
    return {
      left: Math.abs(scrollLeft - left) < 1 ? left : scrollLeft,
      top: Math.abs(scrollTop - top) < 1 ? top : scrollTop,
    };
  }

  #record(cause: PageChangeCause): void {
    if (this.#isHidden()) return;
    const { scrollLeft, scrollTop, clientWidth, clientHeight } = this.#scroller;
    this.#settled = {
      cause,
      left: scrollLeft,
      top: scrollTop,
      width: clientWidth,
      height: clientHeight,
    };
  }

  #isScrolled(): boolean {
    const settled = this.#settled;
    return (
      settled !== null &&
      this.#running === null &&
      !this.#isHidden() &&
      !this.#isAtClamped(settled) &&
      !this.#isReset(settled)
    );
  }

  /** When a pane grows, iOS sends the scroll event of the clamp before `holdAfterResize` runs. */
  #isAtClamped({ left, top }: Settled): boolean {
    const { scrollWidth, scrollHeight, clientWidth, clientHeight } =
      this.#scroller;
    return this.#isAt({
      left: Math.min(left, scrollWidth - clientWidth),
      top: Math.min(top, scrollHeight - clientHeight),
    });
  }

  /** Obsidian attaches a pane again to split it. The offset is then 0 before `holdAfterResize` runs, and a scroll event of an earlier move can still come. */
  #isReset({ width, height }: Settled): boolean {
    const { clientWidth, clientHeight } = this.#scroller;
    return (
      this.#isAt({ left: 0, top: 0 }) &&
      (clientWidth !== width || clientHeight !== height)
    );
  }

  /** In a tab that does not show, each offset is 0. */
  #isHidden(): boolean {
    return this.#scroller.clientHeight === 0;
  }

  /** pdf.js fits the pages of a tab that does not show to a width of 0. Their scale is then below 0 until the resize that follows the show. */
  #isScaled(): boolean {
    return this.#viewer.pdfViewer.currentScale > 0;
  }

  #isAt({ left, top }: Offset): boolean {
    const { scrollLeft, scrollTop } = this.#scroller;
    return Math.abs(scrollTop - top) < 1 && Math.abs(scrollLeft - left) < 1;
  }
}
