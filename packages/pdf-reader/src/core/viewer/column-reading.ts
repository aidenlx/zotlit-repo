import type { DocumentLifetime } from "#/core/document/lifetime.ts";
import type { ReaderHost } from "#/core/host.ts";
import type { PageChars } from "#/core/selection/page-chars.ts";
import type { Columns, Side } from "#/core/shell/columns.ts";
import type { Shell } from "#/core/shell/shell.ts";
import type { ReaderAtoms } from "#/core/state/atoms.ts";
import type { ReaderPlace } from "#/core/types.ts";

import type { PagePoint } from "./anchor.ts";
import type { PageRegistry } from "./pages.ts";
import type { ReadingPlace } from "./place.ts";
import type { ReaderViewer } from "./viewer.ts";

import { drawColumnSteps, STEP_LAYER } from "#/core/chrome/column-step.tsx";
import { columnScale, columnStep, MARGIN } from "#/core/shell/columns.ts";
import { offsetIn, pointAt } from "#/core/viewer/anchor.ts";
import { clientFrame } from "#/core/viewer/client-frame.ts";
import { sheetOf } from "#/core/viewer/place.ts";

interface Options {
  readonly atoms: ReaderAtoms;
  readonly shell: Shell;
  readonly viewer: ReaderViewer;
  readonly scroller: HTMLElement;
  readonly host: ReaderHost;
  readonly pages: PageRegistry;
  readonly lifetime: DocumentLifetime<ReaderPlace>;
}
type Aim = (
  | (Omit<PagePoint, "kind"> & { readonly screenY?: number })
  | { readonly pageIndex: number }
) & {
  readonly side?: Side;
  readonly start?: boolean;
};

export class ColumnReading {
  readonly #options: Options;
  readonly #place: ReadingPlace;
  #chars: PageChars | null = null;
  #here: { pageIndex: number; columns: Columns | null } | null = null;
  #aim: Aim | null = null;
  #available = false;

  constructor(options: Options, place: ReadingPlace) {
    this.#options = options;
    this.#place = place;
    this.#listen();
  }

  open(chars: PageChars | null): void {
    this.clear();
    this.#chars = chars;
    this.#available = false;
  }

  clear(): void {
    this.#aim = null;
    if (this.#here) this.#options.pages.dropLayer(STEP_LAYER);
    this.#here = null;
  }

  get active(): boolean {
    return (
      this.#chars !== null && this.#options.atoms.state.get().zoom === "column"
    );
  }

  get pending(): boolean {
    return this.#aim !== null;
  }

  async nearby(): Promise<boolean> {
    if (this.#available) return true;
    const chars = this.#chars;
    if (!chars) return false;
    const { pageIndex, pageCount } = this.#options.atoms.state.get();
    for (const index of [pageIndex, pageIndex + 1, pageIndex - 1]) {
      if (index >= 0 && index < pageCount && (await chars.reading(index))) {
        if (chars !== this.#chars) return false;
        this.#available = true;
        return true;
      }
    }
    return false;
  }

  go(aim: Aim): void {
    if (!this.active) return;
    this.#aim = aim;
    const chars = this.#chars!;
    void chars.reading(aim.pageIndex).then((columns) => {
      if (this.#aim !== aim) return;
      this.#aim = null;
      const { pageIndex } = aim;
      this.#here = { pageIndex, columns };
      this.#align(aim);
      if (this.pending) return;
      const { atoms, pages, host } = this.#options;
      const { pageCount } = atoms.state.get();
      if (columns) {
        this.#available = true;
        const page = pages.page(pageIndex);
        if (page)
          drawColumnSteps(page, columns, {
            host,
            last: pageIndex === pageCount - 1,
            next: (side) => this.#step(pageIndex, side, 1),
          });
      }
      this.#options.lifetime.check();
      for (const index of [pageIndex - 1, pageIndex + 1]) {
        if (index >= 0 && index < pageCount) void chars.reading(index);
      }
    });
  }

  #side(): Side | null {
    const here = this.#here;
    if (!here?.columns) return null;
    const { viewer, scroller } = this.#options;
    const page = viewer.pageView(here.pageIndex)!;
    const x =
      scroller.scrollLeft +
      scroller.clientWidth / 2 -
      page.div.offsetLeft -
      page.div.clientLeft;
    const [left] = page.viewport.convertToPdfPoint(x, 0) as number[];
    const [a, b] = here.columns;
    return left! > (a[2] + b[0]) / 2 ? 1 : 0;
  }

  #align(aim: Aim): void {
    const { pageIndex, side, start } = aim;
    const { scroller, viewer } = this.#options;
    const { pdfViewer } = viewer;
    const page = viewer.pageView(pageIndex);
    if (!page || scroller.clientWidth === 0) return;
    const columns = this.#here?.columns;
    const point = "left" in aim ? aim : null;
    const index =
      side ??
      (columns && point && point.left >= columns[1][0] - MARGIN - 1 ? 1 : 0);
    const column = columns?.[index];
    let top = point?.top;
    if (column && !start && !point)
      top = pointAt(pageIndex, sheetOf(page), {
        left: 0,
        top: scroller.scrollTop - page.div.offsetTop - page.div.clientTop,
      }).top;
    this.#place.hold("restore", () => {
      if (column)
        pdfViewer.currentScale = columnScale(
          scroller.clientWidth,
          column[2] - column[0],
          page.pdfPage?.userUnit ?? 1,
        );
      else pdfViewer.currentScaleValue = "page-width";
    });
    const sheet = sheetOf(page);
    if (start)
      top = column
        ? column[3] + MARGIN
        : pointAt(pageIndex, sheet, { left: 0, top: 0 }).top;
    else if (point?.screenY !== undefined) {
      const offset = offsetIn({ ...point, kind: "point" }, sheet);
      top = pointAt(pageIndex, sheet, {
        left: offset.left,
        top: offset.top - point.screenY,
      }).top;
    }
    if (top !== undefined)
      this.#place.restore({
        pageIndex,
        left: column ? column[0] - MARGIN : 0,
        top,
      });
  }

  resize(): void {
    if (!this.#here || this.#aim) return;
    const { pageIndex } = this.#here;
    const point = this.#place.point();
    this.#align(
      point?.pageIndex === pageIndex
        ? point
        : { pageIndex, side: this.#side() ?? 0 },
    );
  }

  target(pageIndex: number, element: Element): void {
    if (!this.active) return;
    const page = this.#options.viewer.pageView(pageIndex);
    if (!page) return;
    const box = clientFrame(page.div);
    const hit = element.getBoundingClientRect();
    const target = pointAt(pageIndex, sheetOf(page), {
      left: box.localX(hit.left),
      top: box.localY(hit.top),
    });
    this.go({
      ...target,
      screenY: clientFrame(this.#options.scroller).localY(hit.top),
    });
  }

  step(by: 1 | -1): boolean {
    if (!this.#here || !this.#free()) return false;
    return this.#step(this.#here.pageIndex, this.#side(), by);
  }

  #step(pageIndex: number, side: Side | null, by: 1 | -1): boolean {
    const next = columnStep(
      { pageIndex, side },
      by,
      this.#options.atoms.state.get().pageCount,
    );
    if (!next) return false;
    this.go({ ...next, start: true });
    return true;
  }

  #free(): boolean {
    const { atoms, shell } = this.#options;
    return (
      this.active &&
      !shell.state.sel &&
      !shell.state.writing &&
      shell.state.tool === "off" &&
      atoms.selected.get() === null
    );
  }

  #listen(): void {
    const {
      scroller,
      viewer: { signal },
      host,
    } = this.#options;
    let start: number | undefined;
    let snapping = false;
    let stop: (() => void) | undefined;
    const cancel = () => {
      stop?.();
      snapping = false;
      start = undefined;
    };
    const options = { signal, passive: true };
    const settle = (swipe: boolean) => {
      stop?.();
      snapping = swipe;
      const here = this.#here;
      const window = scroller.ownerDocument.defaultView!;
      const timer = window.setTimeout(() => {
        stop = undefined;
        snapping = false;
        if (!here || this.#here !== here || !this.active || this.pending)
          return;
        const point = this.#place.point();
        if (point && point.pageIndex !== this.#here.pageIndex) {
          this.go({ ...point, side: this.#side() ?? 0 });
        } else if (swipe && this.#free() && this.#here.columns) {
          this.#align({
            pageIndex: this.#here.pageIndex,
            side: this.#side() ?? 0,
          });
        }
      }, 140);
      stop = () => window.clearTimeout(timer);
    };
    signal.addEventListener("abort", cancel, { once: true });
    scroller.addEventListener(
      "scroll",
      () => {
        if (!this.active || start !== undefined) return;
        if (snapping) {
          if ("onscrollend" in scroller) stop?.();
          else settle(true);
        } else if (this.#place.cause() === "user") {
          settle(false);
        }
      },
      options,
    );
    if (!host.platform.touchScreen) return;
    scroller.addEventListener(
      "scrollend",
      () => {
        if (snapping) settle(true);
      },
      options,
    );
    scroller.addEventListener(
      "touchstart",
      (event) => {
        cancel();
        if (this.#free() && event.touches.length === 1)
          start = scroller.scrollLeft;
      },
      options,
    );
    scroller.addEventListener(
      "touchend",
      () => {
        if (start === undefined) return;
        const swipe = Math.abs(start - scroller.scrollLeft) >= 3;
        start = undefined;
        settle(swipe);
      },
      options,
    );
    scroller.addEventListener("touchcancel", cancel, options);
  }
}
