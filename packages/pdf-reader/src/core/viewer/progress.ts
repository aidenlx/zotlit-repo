import type { OutlineNode } from "#/core/chrome/model.ts";
import type { Chapter } from "#/core/shell/progress.ts";
import type { ReaderAtoms } from "#/core/state/atoms.ts";
import type { ShownOutline } from "#/core/state/outline.ts";
import type { PageChangeCause } from "#/core/types.ts";
import type { ReaderViewer } from "#/core/viewer/viewer.ts";

import {
  chapterAt,
  chapterEntries,
  progressOf,
} from "#/core/shell/progress.ts";

const MOVING_MS = 1000;

export interface PaperProgress {
  readonly shownShare: number;
  readonly chapterStarts: readonly number[];
  readonly chapter: string | null;
  readonly justScrolled: boolean;
}

interface Resolved {
  readonly pageIndex: number;
  readonly explicit: readonly unknown[];
}

interface ProgressOptions {
  readonly atoms: ReaderAtoms;
  readonly viewer: ReaderViewer;
  readonly scroller: HTMLElement;
  readonly pages: HTMLElement;
  readonly resolve: (
    dest: string | readonly unknown[],
  ) => Promise<Resolved | null>;
  readonly cause: () => PageChangeCause;
}

function pointOf(explicit: readonly unknown[]): Chapter["pdfPoint"] {
  const [, fit, ...parts] = explicit as [
    unknown,
    { readonly name?: string } | undefined,
    ...(number | null | undefined)[],
  ];
  const [x, y] = fit?.name === "XYZ" ? parts : [0, parts[0]];
  if (!["XYZ", "FitH", "FitBH"].includes(fit?.name ?? "")) return null;
  return typeof y === "number" ? [x ?? 0, y] : null;
}

export class Progress implements Disposable {
  readonly #options: ProgressOptions;
  readonly #bound = new Set<HTMLElement>();
  #running: DisposableStack | null = null;
  #lengths = { shown: 0, total: 0 };
  #chapters: readonly Chapter[] = [];
  #starts: readonly number[] = [];
  #progress = 0;
  #rest: number | undefined;
  #cancelFrame: (() => void) | null = null;

  constructor(options: ProgressOptions) {
    this.#options = options;
  }

  start(): void {
    if (this.#running) return;
    const { atoms, scroller, pages } = this.#options;
    const window = scroller.ownerDocument.defaultView;
    if (!window) return;
    const running = new DisposableStack();
    this.#running = running;
    const observer = new window.ResizeObserver(() => this.#measure());
    observer.observe(scroller);
    observer.observe(pages);
    running.defer(() => observer.disconnect());
    let isOfUser = false;
    let top = 0;
    // The reads come first and the writes come after PDF.js in the frame, so a scroll makes no layout again.
    const scrolled = () => {
      isOfUser = this.#options.cause() === "user";
      top = scroller.scrollTop;
      const shownIn = scroller.ownerDocument.defaultView;
      if (this.#cancelFrame || !shownIn) return;
      const frame = shownIn.requestAnimationFrame(() => {
        this.#cancelFrame = null;
        this.#moveTo(top);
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
    const { atoms, scroller } = this.#options;
    const { clientHeight: shown, scrollHeight: total } = scroller;
    if (shown === 0 || total === 0) return;
    this.#lengths = { shown, total };
    const paper = scroller.getBoundingClientRect().top - scroller.scrollTop;
    this.#starts = this.#chapters.map(
      (chapter) => (this.#topOf(chapter) - paper) / total,
    );
    this.#moveTo(scroller.scrollTop);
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

  #topOf({ pageIndex, pdfPoint }: Chapter): number {
    const view = this.#options.viewer.pageView(pageIndex);
    if (!view) return 0;
    const { top } = view.div.getBoundingClientRect();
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
    const nodes = "items" in outline ? chapterEntries(outline.items) : [];
    const chapters = await Promise.all(
      nodes.map((node) => this.#chapterOf(node)),
    );
    const { registry, outlineAtom } = this.#options.atoms;
    if (running.disposed || registry.get(outlineAtom) !== outline) return;
    this.#chapters = chapters
      .filter((chapter) => chapter !== null)
      .toSorted((a, b) => a.pageIndex - b.pageIndex);
    this.#measure();
  }

  async #chapterOf({ title, dest }: OutlineNode): Promise<Chapter | null> {
    const resolved = dest === null ? null : await this.#options.resolve(dest);
    if (!resolved) return null;
    const { pageIndex, explicit } = resolved;
    return {
      title: title.replaceAll(/\s+/g, " ").trim(),
      pageIndex,
      pdfPoint: pointOf(explicit),
    };
  }
}
