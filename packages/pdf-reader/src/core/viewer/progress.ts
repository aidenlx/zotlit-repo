import type { Chapter } from "#/core/shell/progress.ts";
import type { Shell } from "#/core/shell/shell.ts";
import type { ReaderAtoms } from "#/core/state/atoms.ts";
import type { ShownOutline } from "#/core/state/outline.ts";
import type { PageChangeCause } from "#/core/types.ts";
import type { ReaderViewer } from "#/core/viewer/viewer.ts";

import { Fold, readingDistance } from "#/core/shell/fold.ts";
import { chapterAt, progressOf } from "#/core/shell/progress.ts";
import { clientFrame } from "#/core/viewer/client-frame.ts";

const MOVING_MS = 1000;

export interface PaperProgress {
  readonly shownShare: number;
  readonly chapterStarts: readonly number[];
  readonly chapter: string | null;
  readonly justScrolled: boolean;
}

interface ProgressOptions {
  readonly atoms: ReaderAtoms;
  readonly viewer: ReaderViewer;
  readonly scroller: HTMLElement;
  readonly pages: HTMLElement;
  readonly chaptersOf: (outline: ShownOutline) => Promise<readonly Chapter[]>;
  readonly cause: () => PageChangeCause;
  readonly foldBar: {
    readonly shell: Shell;
    readonly root: HTMLElement;
  } | null;
}

export class Progress implements Disposable {
  readonly #options: ProgressOptions;
  readonly #bound = new Set<HTMLElement>();
  #running: DisposableStack | null = null;
  #lengths = { shown: 0, total: 0, pagesHeight: 0 };
  #chapters: readonly Chapter[] = [];
  #starts: readonly number[] = [];
  #progress = 0;
  readonly #fold = new Fold();
  #rest: number | undefined;
  #cancelFrame: (() => void) | null = null;

  constructor(options: ProgressOptions) {
    this.#options = options;
  }

  start(): void {
    if (this.#running) return;
    const { atoms, scroller, pages, foldBar } = this.#options;
    const window = scroller.ownerDocument.defaultView;
    if (!window) return;
    const running = new DisposableStack();
    this.#running = running;
    const observer = new window.ResizeObserver(() => this.#measure());
    observer.observe(scroller);
    observer.observe(pages, { box: "border-box" });
    running.defer(() => observer.disconnect());
    let isOfUser = false;
    let top = scroller.scrollTop;
    const fold = this.#fold;
    if (foldBar) {
      const controller = new AbortController();
      const passive = { signal: controller.signal, passive: true };
      let finger = false;
      const reset = () => {
        finger = false;
        fold.reset();
      };
      foldBar.root.addEventListener(
        "pointerdown",
        (event) => {
          reset();
          finger =
            event.isPrimary &&
            event.pointerType === "touch" &&
            scroller.contains(event.target as Node);
        },
        { ...passive, capture: true },
      );
      scroller.addEventListener(
        "touchmove",
        (event) => {
          if (finger && event.touches.length === 1) fold.touch(event.timeStamp);
          else reset();
        },
        passive,
      );
      for (const type of ["wheel", "keydown"])
        foldBar.root.addEventListener(type, reset, passive);
      running.defer(() => controller.abort());
      running.defer(reset);
    }
    // The reads come first and the writes come after PDF.js in the frame, so a scroll makes no layout again.
    const scrolled = (event: Event) => {
      const cause = this.#options.cause();
      isOfUser = cause === "user";
      if (foldBar) {
        const before = top;
        top = scroller.scrollTop;
        const { shell } = foldBar;
        const { shown, total } = this.#lengths;
        const read = fold.scroll(
          readingDistance(before, top, total - shown),
          event.timeStamp,
          atoms.selected.get() === null ? cause : "selection",
        );
        if (read) shell.send(read);
        else if (cause === "navigate" && shell.state.bar === "thin")
          shell.send({ type: "touch-thin-line" });
      }
      const shownIn = scroller.ownerDocument.defaultView;
      if (this.#cancelFrame || !shownIn) return;
      const frame = shownIn.requestAnimationFrame(() => {
        this.#cancelFrame = null;
        if (pages.offsetHeight === this.#lengths.pagesHeight)
          this.#moveTo(scroller.scrollTop);
        this.#showScroll(window, isOfUser);
      });
      this.#cancelFrame = () => shownIn.cancelAnimationFrame(frame);
    };
    scroller.addEventListener("scroll", scrolled, { passive: true });
    running.defer(() => scroller.removeEventListener("scroll", scrolled));
    running.defer(() => window.clearTimeout(this.#rest));
    running.defer(() => {
      this.#cancelFrame?.();
      this.#cancelFrame = null;
    });
    running.defer(
      atoms.registry.subscribe(
        atoms.outlineAtom,
        (outline) => void this.#readChapters(outline, running),
        { immediate: true },
      ),
    );
  }

  stop(): void {
    this.#running?.dispose();
    this.#running = null;
    this.#chapters = [];
    const { atoms } = this.#options;
    atoms.write(atoms.progressAtom, null);
  }

  bindVariable(element: HTMLElement): () => void {
    this.#bound.add(element);
    this.#write(element);
    return () => {
      this.#bound.delete(element);
    };
  }

  slideTo(progress: number): void {
    this.#fold.reset();
    const { shown, total } = this.#lengths;
    this.#options.scroller.scrollTo({
      top: progress * Math.max(0, total - shown),
      behavior: "instant",
    });
  }

  [Symbol.dispose](): void {
    this.#running?.dispose();
  }

  #measure(): void {
    const { atoms, scroller, pages } = this.#options;
    const { clientHeight: shown, scrollHeight: total } = scroller;
    if (shown === 0 || total === 0) return;
    this.#lengths = { shown, total, pagesHeight: pages.offsetHeight };
    const { localY } = clientFrame(scroller);
    const { scrollTop } = scroller;
    this.#starts = this.#chapters.map(
      (chapter) => (this.#topOf(chapter, localY) + scrollTop) / total,
    );
    this.#moveTo(scrollTop);
    atoms.write(atoms.progressAtom, {
      justScrolled: false,
      ...atoms.registry.get(atoms.progressAtom),
      shownShare: Math.min(1, shown / total),
      chapterStarts: this.#starts,
      chapter: this.#chapter(),
    });
  }

  #showScroll(window: Window, isOfUser: boolean): void {
    if (!isOfUser) {
      this.#show({ chapter: this.#chapter() });
      return;
    }
    this.#show({ chapter: this.#chapter(), justScrolled: true });
    window.clearTimeout(this.#rest);
    this.#rest = window.setTimeout(
      () => this.#show({ justScrolled: false }),
      MOVING_MS,
    );
  }

  #moveTo(top: number): void {
    this.#progress = progressOf({ top, ...this.#lengths });
    for (const element of this.#bound) this.#write(element);
  }

  #write(element: HTMLElement): void {
    element.style.setProperty("--zpr-at", this.#progress.toFixed(5));
  }

  #show(change: Partial<PaperProgress>): void {
    const { atoms } = this.#options;
    const before = atoms.registry.get(atoms.progressAtom);
    if (!before) return;
    const next = { ...before, ...change };
    if (
      next.chapter !== before.chapter ||
      next.justScrolled !== before.justScrolled
    )
      atoms.write(atoms.progressAtom, next);
  }

  #chapter(): string | null {
    const at = chapterAt(this.#starts, this.#progress);
    return at === null ? null : this.#chapters[at]!.title;
  }

  #topOf(
    { pageIndex, pdfPoint }: Chapter,
    localY: (y: number) => number,
  ): number {
    const view = this.#options.viewer.pageView(pageIndex);
    if (!view) return 0;
    const top = localY(view.div.getBoundingClientRect().top);
    if (pdfPoint === null) return top;
    const [, y] = view.viewport.convertToViewportPoint(...pdfPoint) as [
      number,
      number,
    ];
    return top + Math.max(0, y);
  }

  async #readChapters(
    outline: ShownOutline,
    running: DisposableStack,
  ): Promise<void> {
    const chapters = await this.#options.chaptersOf(outline);
    const { registry, outlineAtom } = this.#options.atoms;
    if (running.disposed || registry.get(outlineAtom) !== outline) return;
    this.#chapters = chapters;
    this.#measure();
  }
}
