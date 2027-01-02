import type { DocumentLifetime } from "#/core/document/lifetime.ts";
import type { ReaderHost } from "#/core/host.ts";
import type { PageChars } from "#/core/selection/page-chars.ts";
import type { Columns, Side } from "#/core/shell/columns.ts";
import type { Shell } from "#/core/shell/shell.ts";
import type { ReaderAtoms } from "#/core/state/atoms.ts";
import type { ReaderPlace } from "#/core/types.ts";

import type { PageRegistry } from "./pages.ts";
import type { ReadingPlace } from "./place.ts";
import type { ReaderViewer } from "./viewer.ts";

import { drawColumnSteps, STEP_LAYER } from "#/core/chrome/column-step.tsx";
import { columnScale, columnStep, MARGIN } from "#/core/shell/columns.ts";

interface Options {
  readonly atoms: ReaderAtoms;
  readonly shell: Shell;
  readonly viewer: ReaderViewer;
  readonly scroller: HTMLElement;
  readonly host: ReaderHost;
  readonly pages: PageRegistry;
  readonly lifetime: DocumentLifetime<ReaderPlace>;
}
interface Aim {
  readonly pageIndex: number;
  readonly left?: number;
  readonly top?: number;
  readonly side?: Side;
  readonly start?: boolean;
}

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

  #align({ pageIndex, side, left, top, start }: Aim): void {
    const { scroller, viewer } = this.#options;
    const { pdfViewer } = viewer;
    const page = viewer.pageView(pageIndex);
    if (!page || scroller.clientWidth === 0) return;
    const columns = this.#here?.columns;
    const before = page.div.offsetTop + page.div.clientTop;
    const y = (
      page.viewport.convertToPdfPoint(
        0,
        scroller.scrollTop - before,
      ) as number[]
    )[1]!;
    if (!columns) {
      this.#place.hold("restore", () => {
        pdfViewer.currentScaleValue = "page-width";
      });
      if (start || top !== undefined)
        this.#place.restore({
          pageIndex,
          left: 0,
          top: top ?? (page.viewport.convertToPdfPoint(0, 0) as number[])[1]!,
        });
      return;
    }
    const index =
      side ??
      (left !== undefined && left >= columns[1][0] - MARGIN - 1 ? 1 : 0);
    const [x, , right, high] = columns[index];
    const scale = columnScale(
      scroller.clientWidth,
      right - x,
      page.pdfPage?.userUnit ?? 1,
    );
    this.#place.hold("restore", () => {
      pdfViewer.currentScale = scale;
    });
    this.#place.restore({
      pageIndex,
      left: x - MARGIN,
      top: start ? high + MARGIN : (top ?? y),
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
    const box = page.div.getBoundingClientRect();
    const hit = element.getBoundingClientRect();
    const x = ((hit.left - box.left) * page.viewport.width) / box.width;
    this.go({
      pageIndex,
      left: (page.viewport.convertToPdfPoint(x, 0) as number[])[0]!,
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
          this.go({
            ...point,
            side: point.pageIndex < this.#here.pageIndex ? 1 : 0,
          });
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
        if (
          this.active &&
          !snapping &&
          start === undefined &&
          this.#place.cause() === "user"
        )
          settle(false);
      },
      options,
    );
    if (!host.platform.touchScreen) return;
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
