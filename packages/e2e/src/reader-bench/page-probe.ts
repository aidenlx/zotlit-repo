import type { App } from "obsidian";

import type { PdfReader } from "@zotlit/pdf-reader";
import type { PdfReaderView } from "@zotlit/pdf-reader/obsidian";

import type { Pane, Point } from "./gestures.ts";
import type {
  AuditRecording,
  PinchRecording,
  ScrollRecording,
} from "./recording.ts";

export type GestureMode = "pinch" | "audit" | "scroll";
export interface Opened extends Pane {
  readonly pages: number;
  readonly ms: number;
  readonly page: number;
}

export interface PageProbe {
  open(path: string): Promise<Opened>;
  close(): void;
  goTo(page: number): Promise<boolean>;
  coversAt(points: readonly Point[]): (string | null)[];
  start(mode: GestureMode): void;
  drawn(): Promise<boolean>;
  still(): Promise<number>;
  top(): number;
  pinch(): PinchRecording;
  audit(): AuditRecording;
  scroll(): ScrollRecording;
  marks(page: number, count: number): void;
  canvasMegabytes(): number;
  loopMs(): number;
  frameMs(): Promise<number>;
}

declare global {
  var app: App;
  var __readerBench: PageProbe | undefined;
}

/** Runs in the page of Obsidian as text, so it uses nothing outside its body. */
export function installPageProbe(): true {
  const { app } = globalThis;
  const MARKS_PER_PAGE = 100;
  const SHARP = 0.97;
  const POLL_MS = 30;
  /** A wheel has no last event, so this rest ends its gesture. */
  const WHEEL_REST_MS = 100;
  const { value: uncountedReadBox } = Object.getOwnPropertyDescriptor(
    Element.prototype,
    "getBoundingClientRect",
  ) as { value: (this: Element) => DOMRect };
  const boxOf = (element: Element) => uncountedReadBox.call(element);

  let reader: PdfReader;
  let scroller: HTMLElement;
  let viewer: HTMLElement;
  let pages: HTMLElement[] = [];
  let life = new AbortController();
  let stopMarks = () => {};
  let stopCounting = () => 0;

  interface Look {
    readonly page: HTMLElement;
    readonly drawn: boolean;
    readonly sharp: boolean;
    readonly text: boolean;
    readonly share: number;
  }

  const rest = (ms: number) => new Promise((done) => setTimeout(done, ms));
  const until = async (check: () => boolean, ms: number) => {
    for (const end = performance.now() + ms; performance.now() < end;) {
      if (check()) return true;
      await rest(POLL_MS);
    }
    return false;
  };

  const look = (): Look[] => {
    const view = boxOf(scroller);
    const seen: Look[] = [];
    for (const page of pages) {
      const box = boxOf(page.querySelector(".canvasWrapper") ?? page);
      if (box.bottom <= view.top + 1) continue;
      if (box.top >= view.bottom - 1) break;
      const left = Math.max(box.left, view.left);
      const top = Math.max(box.top, view.top);
      const right = Math.min(box.right, view.right);
      const bottom = Math.min(box.bottom, view.bottom);
      let drawn = false;
      let sharp = false;
      for (const canvas of page.querySelectorAll<HTMLCanvasElement>(
        ".canvasWrapper canvas",
      )) {
        if (canvas.width === 0 || canvas.hidden !== false) continue;
        drawn = true;
        const over = boxOf(canvas);
        const covers =
          over.left <= left + 1 &&
          over.top <= top + 1 &&
          over.right >= right - 1 &&
          over.bottom >= bottom - 1;
        if (covers && canvas.width / over.width / devicePixelRatio > SHARP)
          sharp = true;
      }
      const text = page.querySelector<HTMLElement>(".textLayer");
      seen.push({
        page,
        drawn,
        sharp,
        text: text?.hidden === false,
        share:
          (Math.max(0, right - left) * (bottom - top)) /
          (view.width * view.height),
      });
    }
    return seen;
  };
  const isSharp = (seen = look()) =>
    seen.length > 0 && seen.every(({ sharp }) => sharp);

  const newGesture = (mode: GestureMode | null) => ({
    mode,
    zero: performance.now(),
    frames: [] as number[],
    fingers: [] as [number, number][],
    released: null as number | null,
    lastWheel: null as number | null,
    steps: [] as [number, number][],
    canvases: [] as number[],
    drawnAt: null as number | null,
    tops: [] as number[],
    seen: [] as number[],
    empty: [] as number[],
    soft: [] as number[],
    emptyFrames: 0,
    middle: [0, 0] as [number, number],
    anchor: null as { page: HTMLElement; x: number; y: number } | null,
    offsets: [] as [number, number, number][],
  });
  let gesture = newGesture(null);
  const now = () => performance.now() - gesture.zero;

  const anchorAt = (x: number, y: number) => {
    gesture.middle = [x, y];
    for (const { page } of look()) {
      const box = boxOf(page.querySelector(".canvasWrapper") ?? page);
      if (y < box.top || y > box.bottom) continue;
      gesture.anchor = {
        page,
        x: (x - box.left) / box.width,
        y: (y - box.top) / box.height,
      };
    }
  };
  const readAnchor = () => {
    const { anchor, middle } = gesture;
    if (!anchor) return;
    const box = boxOf(
      anchor.page.querySelector(".canvasWrapper") ?? anchor.page,
    );
    gesture.offsets.push([
      now(),
      box.left + anchor.x * box.width - middle[0],
      box.top + anchor.y * box.height - middle[1],
    ]);
  };

  const onFrame = () => {
    const seen = look();
    const emptyShare = seen
      .filter(({ drawn }) => !drawn)
      .reduce((sum, { share }) => sum + share, 0);
    if (gesture.mode === "scroll") {
      gesture.tops.push(scroller.scrollTop);
      gesture.seen.push(seen.reduce((sum, { share }) => sum + share, 0));
      gesture.empty.push(emptyShare);
      gesture.soft.push(
        seen
          .filter(({ drawn, sharp }) => drawn && !sharp)
          .reduce((sum, { share }) => sum + share, 0),
      );
      return;
    }
    if (gesture.mode === "audit") {
      if (gesture.steps.length > 0) readAnchor();
      if (gesture.released === null && emptyShare > 0.01) gesture.emptyFrames++;
    }
    if (
      gesture.released !== null &&
      gesture.drawnAt === null &&
      isSharp(seen) &&
      seen.every(({ text }) => text)
    )
      gesture.drawnAt = now();
  };

  const watch = () => {
    life.abort();
    life = new AbortController();
    const { signal } = life;
    const listen = { capture: true, passive: true, signal };
    const middleOf = ({ touches }: TouchEvent): [number, number] => {
      const all = [...touches];
      return [
        all.reduce((sum, touch) => sum + touch.clientX, 0) / all.length,
        all.reduce((sum, touch) => sum + touch.clientY, 0) / all.length,
      ];
    };
    window.addEventListener(
      "touchstart",
      (event) => {
        gesture.fingers.push([now(), event.touches.length]);
        gesture.released = null;
        if (gesture.mode === "audit" && event.touches.length === 2)
          anchorAt(...middleOf(event));
      },
      listen,
    );
    window.addEventListener(
      "touchmove",
      (event) => {
        if (gesture.mode === "audit" && event.touches.length === 2)
          gesture.middle = middleOf(event);
      },
      listen,
    );
    const up = (event: TouchEvent) => {
      if (event.touches.length === 0) gesture.released = now();
    };
    window.addEventListener("touchend", up, listen);
    window.addEventListener("touchcancel", up, listen);
    window.addEventListener(
      "wheel",
      (event) => {
        if (gesture.lastWheel === null) {
          gesture.fingers.push([now(), 2]);
          if (gesture.mode === "audit") anchorAt(event.clientX, event.clientY);
        }
        gesture.lastWheel = now();
        gesture.released = null;
      },
      listen,
    );

    let scale = "";
    const steps = new MutationObserver(() => {
      const next = viewer.style.getPropertyValue("--scale-factor");
      if (next === scale) return;
      scale = next;
      gesture.steps.push([now(), Number(next)]);
    });
    scale = viewer.style.getPropertyValue("--scale-factor");
    steps.observe(viewer, { attributes: true, attributeFilter: ["style"] });
    const canvases = new MutationObserver((changes) => {
      for (const { addedNodes } of changes)
        for (const node of addedNodes)
          if (node.nodeName === "CANVAS") gesture.canvases.push(now());
    });
    canvases.observe(viewer, { childList: true, subtree: true });
    signal.addEventListener("abort", () => {
      steps.disconnect();
      canvases.disconnect();
    });

    const tick = () => {
      if (signal.aborted) return;
      if (gesture.mode !== null) {
        gesture.frames.push(now());
        if (
          gesture.lastWheel !== null &&
          gesture.released === null &&
          now() - gesture.lastWheel > WHEEL_REST_MS
        )
          gesture.released = gesture.lastWheel;
        const mayReadLayout =
          gesture.mode !== "pinch" || gesture.released !== null;
        if (mayReadLayout) onFrame();
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  };

  const countLayouts = () => {
    let dirty = false;
    let forced = 0;
    const undo: (() => void)[] = [];
    const read = () => {
      if (dirty) forced++;
      dirty = false;
    };
    const wrap = (prototype: object, key: string, before: () => void) => {
      const own = Object.getOwnPropertyDescriptor(prototype, key);
      if (!own) return;
      const { get, value } = own as {
        get?: () => unknown;
        value?: (...args: unknown[]) => unknown;
      };
      Object.defineProperty(
        prototype,
        key,
        get
          ? {
              ...own,
              get(this: unknown) {
                before();
                return get.call(this);
              },
            }
          : {
              ...own,
              value(this: unknown, ...args: unknown[]) {
                before();
                return value!.apply(this, args);
              },
            },
      );
      undo.push(() => Object.defineProperty(prototype, key, own));
    };
    for (const key of [
      "clientWidth",
      "clientHeight",
      "clientTop",
      "clientLeft",
      "scrollTop",
      "scrollLeft",
      "scrollWidth",
      "scrollHeight",
      "getBoundingClientRect",
    ])
      wrap(Element.prototype, key, read);
    for (const key of [
      "offsetTop",
      "offsetLeft",
      "offsetWidth",
      "offsetHeight",
      "offsetParent",
    ])
      wrap(HTMLElement.prototype, key, read);
    for (const key of ["setProperty", "removeProperty"])
      wrap(CSSStyleDeclaration.prototype, key, () => (dirty = true));
    stopCounting = () => {
      for (const each of undo) each();
      stopCounting = () => 0;
      return forced;
    };
  };

  const drawMarks = (page: HTMLElement) => {
    const NS = "http://www.w3.org/2000/svg";
    page.querySelector(".reader-bench-marks")?.remove();
    const svg = document.createElementNS(NS, "svg");
    svg.classList.add("reader-bench-marks");
    svg.setAttribute("viewBox", "0 0 595 842");
    svg.setAttribute("preserveAspectRatio", "none");
    svg.style.cssText =
      "position:absolute;inset:0;width:100%;height:100%;overflow:hidden;pointer-events:none";
    for (let index = 0; index < MARKS_PER_PAGE; index++) {
      const rect = document.createElementNS(NS, "rect");
      for (const [name, value] of Object.entries({
        x: 48 + (index % 2) * 258,
        y: 62 + Math.floor(index / 2) * 14.4,
        width: 240,
        height: 10,
        fill: ["#ffd400", "#5fb236", "#2ea8e5"][index % 3]!,
      }))
        rect.setAttribute(name, String(value));
      rect.style.cssText = "opacity:.4;mix-blend-mode:multiply";
      svg.append(rect);
    }
    page.append(svg);
  };

  globalThis.__readerBench = {
    async open(path) {
      const file = app.vault.getFileByPath(path);
      if (!file) throw new Error(`the vault has no ${path}`);
      const leaf = app.workspace.getLeaf(false);
      const start = performance.now();
      await leaf.openFile(file);
      app.workspace.setActiveLeaf(leaf, { focus: false });
      const view = leaf.view as PdfReaderView;
      if (!(await until(() => view.reader != null, 30_000)))
        throw new Error(
          `the view ${leaf.view.getViewType()} has no ZotLit Reader`,
        );
      reader = view.reader!;
      await reader.whenReady();
      scroller = reader.root.querySelector('[data-zpr-part="scroller"]')!;
      viewer = scroller.querySelector(".pdfViewer")!;
      pages = [...viewer.querySelectorAll<HTMLElement>(".page")];
      while (!isSharp()) {
        if (performance.now() - start > 30_000)
          throw new Error(`no sharp page of ${path} in 30 s`);
        await new Promise(requestAnimationFrame);
      }
      const ms = performance.now() - start;
      await reader.settled();
      stopMarks();
      watch();
      const box = boxOf(scroller);
      return {
        box: [box.left, box.top, box.right, box.bottom],
        paddingBottom: Number.parseFloat(
          getComputedStyle(scroller).paddingBottom,
        ),
        windowHeight: innerHeight,
        pages: pages.length,
        ms,
        page: reader.state.get().pageIndex + 1,
      };
    },
    close() {
      stopMarks();
      life.abort();
      app.workspace.getLeaf(false).detach();
    },
    async goTo(number) {
      gesture = newGesture(null);
      reader.set({ zoom: "page-width" });
      await reader.navigate({ pageIndex: number - 1 });
      const page = boxOf(pages[number - 1]!);
      const view = boxOf(scroller);
      scroller.scrollTop +=
        page.top - view.top - (scroller.clientHeight - page.height) / 2;
      await rest(250);
      const sharp = await until(() => isSharp(), 8000);
      await rest(350);
      return sharp;
    },
    coversAt: (points) =>
      points.map(([x, y]) => {
        const element = document.elementFromPoint(x, y);
        if (scroller.contains(element)) return null;
        const part = element?.closest("[data-zpr-part]") ?? element;
        return part?.outerHTML.slice(0, 120) ?? "nothing of the window";
      }),
    start(mode) {
      if (mode === "audit") countLayouts();
      gesture = newGesture(mode);
    },
    drawn: () => until(() => gesture.drawnAt !== null, 6000),
    top: () => scroller.scrollTop,
    async still() {
      let last = -1;
      let same = 0;
      for (
        const end = performance.now() + 6000;
        same < 8 && performance.now() < end;
      ) {
        await rest(50);
        same = scroller.scrollTop === last ? same + 1 : 0;
        last = scroller.scrollTop;
      }
      return last;
    },
    pinch() {
      const { frames, fingers, released, steps, canvases, drawnAt } = gesture;
      gesture = newGesture(null);
      return { frames, fingers, released, steps, canvases, drawnAt };
    },
    audit() {
      const layouts = stopCounting();
      const { steps, emptyFrames, offsets, released } = gesture;
      gesture = newGesture(null);
      return {
        steps: steps.length,
        layouts,
        emptyFrames,
        released,
        offsets,
      };
    },
    scroll() {
      const { frames, fingers, tops, seen, empty, soft } = gesture;
      gesture = newGesture(null);
      return {
        frames,
        firstTouch: fingers[0]?.[0] ?? null,
        tops,
        seen,
        empty,
        soft,
        height: scroller.clientHeight,
      };
    },
    marks(number, count) {
      stopMarks();
      for (const each of viewer.querySelectorAll(".reader-bench-marks"))
        each.remove();
      const marked = new Set(
        pages
          .map((page, index) => ({ page, far: Math.abs(index + 1 - number) }))
          .toSorted((a, b) => a.far - b.far)
          .slice(0, Math.ceil(count / MARKS_PER_PAGE))
          .map(({ page }) => page),
      );
      for (const page of marked)
        if (page.querySelector("canvas")) drawMarks(page);
      stopMarks = reader.on("page-rendered", ({ page }) => {
        const element = pages[page.pageIndex]!;
        if (marked.has(element)) drawMarks(element);
      });
    },
    canvasMegabytes() {
      let bytes = 0;
      for (const canvas of viewer.querySelectorAll("canvas"))
        bytes += canvas.width * canvas.height * 4;
      return bytes / 1e6;
    },
    loopMs() {
      const run = () => {
        const start = performance.now();
        let value = 0;
        for (let index = 0; index < 2e7; index++)
          value = (value * 31 + index) | 0;
        return performance.now() - start + (Number.isNaN(value) ? 1 : 0);
      };
      return Math.min(run(), run(), run());
    },
    async frameMs() {
      const frames: number[] = [];
      while (frames.length < 60)
        frames.push(
          await new Promise<number>((done) => requestAnimationFrame(done)),
        );
      return (frames.at(-1)! - frames[0]!) / (frames.length - 1);
    },
  };
  return true;
}
