import type { LowerEdge, ReaderHost } from "#/core/host.ts";
import type { ListWant } from "#/core/shell/dock-place.ts";
import type { Turn } from "#/core/shell/form.ts";
import type { Sides } from "#/core/shell/free-area.ts";
import type { InputKind } from "#/core/shell/input-kind.ts";
import type { Shell } from "#/core/shell/shell.ts";
import type { Size } from "#/core/shell/state.ts";
import type { ListRoom } from "#/core/state/atoms.ts";
import type { SurfaceKind } from "#/core/types.ts";

import { fitsBeside } from "#/core/shell/dock-place.ts";
import { sizeOf, turnOf } from "#/core/shell/form.ts";
import { freeArea } from "#/core/shell/free-area.ts";
import { inputAt, pointed } from "#/core/shell/input-kind.ts";
import { clientFrame } from "#/core/viewer/client-frame.ts";

const NO_SIDES = { left: 0, top: 0, right: 0, bottom: 0 };

interface SurroundingsOptions {
  readonly host: Pick<ReaderHost, "platform" | "lowerEdge" | "paneRect">;
  readonly kind: SurfaceKind;
  readonly root: HTMLElement;
  readonly scroller: HTMLElement;
  readonly shell: Shell;
  readonly list: () => ListWant;
  readonly headerPlace: HTMLElement | undefined;
  readonly onListRoom: (room: ListRoom) => void;
  readonly edgeChanged: () => void;
  readonly signal: AbortSignal;
}

const sizeIn = (
  { clientWidth: width }: HTMLElement,
  list: ListWant,
  phone: Turn | null,
): Size | null => sizeOf({ width, phone, fitsList: fitsBeside(width, list) });

/** For the first draw, so that a kept list has its room before the first page gets its place. */
export function firstSize(
  { platform, lowerEdge }: SurroundingsOptions["host"],
  root: HTMLElement,
  list: ListWant,
): Size | null {
  const { clientWidth: width, clientHeight: height } = root;
  const { keyboard } = lowerEdge.get();
  const turn = platform.phone
    ? turnOf({ width, height, keyboard }, null)
    : null;
  return sizeIn(root, list, turn);
}

export class Surroundings implements Disposable {
  readonly #options: SurroundingsOptions;
  #input: InputKind;
  #turn: Turn | null = null;
  #edge: LowerEdge = { covered: 0, keyboard: 0 };
  #stop: (() => void) | null = null;

  constructor(options: SurroundingsOptions) {
    this.#options = options;
    const { host, root, signal } = options;
    const { touchScreen } = host.platform;
    this.#input = inputAt(touchScreen);
    root.toggleAttribute("data-zpr-touch", touchScreen);
    this.stepped();
    this.#writeInput();
    for (const type of ["pointerdown", "pointermove"] as const)
      root.addEventListener(type, (event) => this.#pointed(type, event), {
        signal,
        capture: true,
        passive: true,
      });
    this.connect();
  }

  readonly #onContentBlur = (event: Event): void => {
    const { currentTarget, relatedTarget } = event as FocusEvent;
    if (!(currentTarget as Element).contains(relatedTarget as Node | null))
      this.measure();
  };

  connect(): void {
    this.#stop?.();
    const { host, root } = this.#options;
    const Observer = root.ownerDocument.defaultView?.ResizeObserver;
    if (!Observer) return;
    const observer = new Observer(() => this.measure());
    observer.observe(root);
    this.#readEdge();
    const stopEdge = host.lowerEdge.subscribe((edge) => {
      this.#readEdge(edge);
      this.measure();
      this.#options.edgeChanged();
    });
    this.#stop = () => {
      observer.disconnect();
      stopEdge();
    };
  }

  measure(): void {
    const { host, root, shell, list, headerPlace, onListRoom } = this.#options;
    const { clientWidth: width, clientHeight: height } = root;
    if (width === 0) {
      shell.send({ type: "go-behind" });
      return;
    }
    this.#turn = host.platform.phone
      ? turnOf({ width, height, keyboard: this.#edge.keyboard }, this.#turn)
      : null;
    this.#keepClear();
    shell.send({ type: "come-back" });
    const wanted = list();
    onListRoom({
      fitsBeside: fitsBeside(width, { ...wanted, place: "beside" }),
      headerInSight:
        headerPlace !== undefined && headerPlace.offsetParent !== null,
    });
    const inUse = this.#extensionInUse();
    if (inUse) {
      inUse.addEventListener("focusout", this.#onContentBlur);
      return;
    }
    shell.send({ type: "resize", size: sizeIn(root, wanted, this.#turn) });
  }

  stepped(): void {
    const { root, shell } = this.#options;
    root.dataset.zprForm = shell.state.form;
  }

  [Symbol.dispose](): void {
    this.#stop?.();
  }

  paperInView(): Sides {
    this.#readEdge();
    this.#keepClear();
    const { scroller } = this.#options;
    const { bounds, clientX, clientY, scale } = clientFrame(scroller);
    const { paddingBottom } = getComputedStyle(scroller);
    const { clientWidth, clientHeight } =
      scroller.ownerDocument.documentElement;
    return freeArea({
      pane: this.#options.host.paneRect?.(),
      paper: {
        left: clientX(0),
        top: clientY(0),
        right: clientX(scroller.clientWidth),
        bottom: bounds.bottom,
      },
      window: { width: clientWidth, height: clientHeight },
      covered: { ...NO_SIDES, bottom: this.#edge.covered },
      docked: {
        ...NO_SIDES,
        bottom: Number.parseFloat(paddingBottom) * scale,
      },
    });
  }

  #readEdge(edge = this.#options.host.lowerEdge.get()): void {
    this.#edge = edge;
    this.#options.root.toggleAttribute("data-zpr-keyboard", edge.keyboard > 0);
  }

  /** A change of place would take the focus from it. */
  #extensionInUse(): Element | null {
    return this.#options.root.querySelector(
      "[data-zpr-part='sidebar'] [data-zpr-extension]:focus-within",
    );
  }

  /** Only a view keeps its place in the window: an embed scrolls with its note. */
  #keepClear(): void {
    const { kind, root } = this.#options;
    if (kind !== "view") return;
    const paper = root.getBoundingClientRect();
    // An iPad that turns still has the old innerHeight here.
    const { clientWidth, clientHeight } = root.ownerDocument.documentElement;
    const free = freeArea({
      paper,
      window: { width: clientWidth, height: clientHeight },
      covered: { ...NO_SIDES, bottom: this.#edge.covered },
      docked: NO_SIDES,
    });
    root.style.setProperty(
      "--zpr-lower-room",
      `${Math.max(0, paper.bottom - free.bottom)}px`,
    );
  }

  #pointed(type: "pointerdown" | "pointermove", event: PointerEvent): void {
    const { scroller, shell } = this.#options;
    const { kind } = this.#input;
    if (kind === "mouse" && event.pointerType === "mouse") return;
    const { pointerType, clientX, clientY, buttons, timeStamp } = event;
    this.#input = pointed(this.#input, {
      type,
      pointerType,
      clientX,
      clientY,
      buttons,
      timeStamp,
      onControl: !scroller.contains(event.target as Node),
      stripOpen: shell.state.surface !== "none",
    });
    if (this.#input.kind !== kind) this.#writeInput();
  }

  #writeInput(): void {
    this.#options.root.dataset.zprInput = this.#input.kind;
  }
}
