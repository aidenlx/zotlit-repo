import type { LowerEdge, ReaderHost } from "#/core/host.ts";
import type { Turn } from "#/core/shell/form.ts";
import type { InputKind } from "#/core/shell/input-kind.ts";
import type { Shell } from "#/core/shell/shell.ts";
import type { SurfaceKind } from "#/core/types.ts";

import { sizeOf, turnOf } from "#/core/shell/form.ts";
import { freeArea } from "#/core/shell/free-area.ts";
import { inputAt, pointed } from "#/core/shell/input-kind.ts";

/** What the paper keeps beside the list, so that its text stays readable. */
const PAPER_BESIDE_LIST_PX = 540;

const NO_SIDES = { left: 0, top: 0, right: 0, bottom: 0 };

interface SurroundingsOptions {
  readonly host: Pick<ReaderHost, "platform" | "lowerEdge">;
  readonly kind: SurfaceKind;
  readonly root: HTMLElement;
  readonly scroller: HTMLElement;
  readonly shell: Shell;
  readonly listWidth: () => number;
  readonly signal: AbortSignal;
}

/** Follows the pane, the lower edge of the window and the pointer, and writes what they mean for the shell on the root. */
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

  /** Again after a move to another window, whose observers and lower edge are its own. */
  connect(): void {
    this.#stop?.();
    const { host, root } = this.#options;
    const Observer = root.ownerDocument.defaultView?.ResizeObserver;
    if (!Observer) return;
    const observer = new Observer(() => this.measure());
    observer.observe(root);
    this.#edge = host.lowerEdge.get();
    const stopEdge = host.lowerEdge.subscribe((edge) => {
      this.#edge = edge;
      this.measure();
    });
    this.#stop = () => {
      observer.disconnect();
      stopEdge();
    };
  }

  measure(): void {
    const { host, root, shell, listWidth } = this.#options;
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
    shell.send({
      type: "resize",
      size: sizeOf({
        width,
        phone: this.#turn,
        fitsList: width - listWidth() >= PAPER_BESIDE_LIST_PX,
      }),
    });
  }

  stepped(): void {
    const { root, shell } = this.#options;
    root.dataset.zprForm = shell.state.form;
  }

  [Symbol.dispose](): void {
    this.#stop?.();
  }

  /** An embed scrolls with its note, so what covers the window covers no fixed part of it. */
  #keepClear(): void {
    const { kind, root } = this.#options;
    const window = root.ownerDocument.defaultView;
    if (kind !== "view" || !window) return;
    const paper = root.getBoundingClientRect();
    const free = freeArea({
      paper,
      window: { width: window.innerWidth, height: window.innerHeight },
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
