import type { HoverParent } from "obsidian";
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";

import { SingletonHoverPopover } from "@zotlit/obsidian-kit/singleton-hover-popover.ts";

import "./style.css";

export const CITATION_POPOVER_WAIT_TIME = 300;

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

  constructor(parent: HoverParent, targetEl: HTMLElement) {
    super(parent, targetEl, CITATION_POPOVER_WAIT_TIME);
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
    this.load();
  }

  get shown(): boolean {
    return this.hoverEl.isConnected;
  }

  render(content: ReactNode): boolean {
    if (!this.#root) return false;
    flushSync(() => this.#root?.render(content));
    if (this.hoverEl.isConnected) this.position();
    return true;
  }

  override retarget(target: HTMLElement): void {
    this.staticPos = null;
    super.retarget(target);
    if (this.hoverEl.isConnected) this.position();
  }

  override position(): void {
    super.position();
    const { style, dataset } = this.hoverEl;
    const placement = citationPopoverPlacement(style);
    if (placement) dataset.citationPopoverPlacement = placement;
    else delete dataset.citationPopoverPlacement;
  }
}
