import type { HoverParent } from "obsidian";
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";

import { SingletonHoverPopover } from "@zotlit/obsidian-kit/singleton-hover-popover.ts";

import type { Point } from "./safe-polygon.ts";
import { SafePolygon } from "./safe-polygon.ts";
import { linesOf, nearestLine } from "./target-line.ts";
import "./style.css";

export const CITATION_POPOVER_WAIT_TIME = 300;

const POINTER_REST_MS = 50;

export type PointerRelease = "released" | "closed";

export function citationPopoverPlacement(style: {
  readonly top: string;
  readonly bottom: string;
}): "above" | "below" | undefined {
  if (style.top !== "") return "below";
  if (style.bottom !== "") return "above";
  return undefined;
}

export class CitationHoverPopover extends SingletonHoverPopover {
  #root: Root | null;
  readonly #polygon: SafePolygon;
  readonly #waiting = new Set<(release: PointerRelease) => void>();
  #pointer: Point;
  #line: number | null = null;
  #approached = false;
  #rest = 0;

  constructor(parent: HoverParent, targetEl: HTMLElement, pointer: Point) {
    super(parent, targetEl, CITATION_POPOVER_WAIT_TIME);
    this.#pointer = pointer;
    this.#polygon = new SafePolygon(pointer);
    this.hoverEl.classList.add("zt-citation-popover");
    this.hoverEl.dataset.citationPopover = "";
    const mount = this.hoverEl.createDiv();
    mount.classList.add("zt-root", "zt-citation-popover-content");
    this.#root = createRoot(mount);
    this.watchResize(mount);
    this.register(() => {
      this.#root?.unmount();
      this.#root = null;
    });
    this.#followPointer(targetEl.win);
    this.load();
  }

  get approached(): boolean {
    return this.#approached;
  }

  onRelease(callback: (release: PointerRelease) => void): () => void {
    this.#waiting.add(callback);
    return () => this.#waiting.delete(callback);
  }

  override shouldShowSelf(): boolean {
    return this.#approached || super.shouldShowSelf();
  }

  #followPointer(win: Window): void {
    const capture = { capture: true };
    const track = (event: PointerEvent) => {
      this.#pointer = { x: event.clientX, y: event.clientY };
      if (event.pointerType === "mouse") this.#track(win, this.#pointer);
    };
    // Chromium sends the events of one move in this order: `pointerover`,
    // `mouseleave`, `mouseover`, `pointermove`, `mousemove`.
    this.registerDomEvent(win, "pointerover", track, capture);
    this.registerDomEvent(win, "pointermove", track, capture);
    this.registerDomEvent(
      win,
      "mousemove",
      () => {
        if (!this.#approached) this.#release("released");
      },
      capture,
    );
    this.register(() => {
      win.clearTimeout(this.#rest);
      this.#release("closed");
    });
  }

  #track(win: Window, at: Point): void {
    win.clearTimeout(this.#rest);
    if (!this.hoverEl.isConnected) {
      this.#polygon.rest(at);
      return;
    }
    this.#approach(
      this.#polygon.move(at, this.hoverEl.getBoundingClientRect()),
    );
    if (!this.#approached) return;
    this.#rest = win.setTimeout(() => {
      this.#polygon.rest(at);
      this.#approach(false);
      this.#release("released");
    }, POINTER_REST_MS);
  }

  #approach(approached: boolean): void {
    if (approached === this.#approached) return;
    this.#approached = approached;
    this.transition();
  }

  #release(release: PointerRelease): void {
    for (const callback of this.#waiting) callback(release);
  }

  render(content: ReactNode): boolean {
    if (!this.#root) return false;
    flushSync(() => this.#root?.render(content));
    if (this.hoverEl.isConnected) this.position();
    return true;
  }

  override retarget(target: HTMLElement): void {
    this.staticPos = null;
    if (target !== this.targetEl) this.#line = null;
    super.retarget(target);
    if (this.hoverEl.isConnected) this.position();
  }

  override position(): void {
    super.position();
    this.#moveToLine();
    const { style, dataset } = this.hoverEl;
    const placement = citationPopoverPlacement(style);
    if (placement) dataset.citationPopoverPlacement = placement;
    else delete dataset.citationPopoverPlacement;
  }

  #moveToLine(): void {
    const lines = linesOf(this.targetEl?.getClientRects() ?? []);
    this.#line ??= nearestLine(lines, this.#pointer);
    const line = lines[this.#line];
    if (line && lines.length > 1) this.popover.reposition(line);
  }
}
