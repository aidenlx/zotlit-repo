import type { Component, HoverParent } from "obsidian";
import type { ReactNode } from "react";

import { CitationHoverPopover } from "./popover.ts";

export type HoverPopoverFactory = (
  parent: HoverParent,
  target: HTMLElement,
) => CitationHoverPopover;

export interface HoverVisit<T> {
  readonly popover: CitationHoverPopover;
  readonly subscriptions: DisposableStack;
  readonly state: T;
}

export interface PopoverPart {
  owner: Component;
  subscriptions: DisposableStack;
  draw: (content: ReactNode) => boolean;
}

interface Visit<T> {
  hoverParent: HoverParent;
  popover: CitationHoverPopover;
  window: Window;
  subscriptions: DisposableStack;
  state: T;
}

export class HoverVisits<T> {
  readonly #visits = new Set<Visit<T>>();
  readonly #fresh;
  readonly #openPopover;

  constructor(
    fresh: () => T,
    openPopover: HoverPopoverFactory = (parent, target) =>
      new CitationHoverPopover(parent, target),
  ) {
    this.#fresh = fresh;
    this.#openPopover = openPopover;
  }

  open(hoverParent: HoverParent, targetEl: HTMLElement): HoverVisit<T> {
    for (const { popover, window } of this.#under(hoverParent)) {
      if (window !== targetEl.win) popover.hide();
    }
    const visits = this.#under(hoverParent);
    const shown = visits.find(({ popover }) => popover.shown);
    const waiting = visits.find(({ popover }) => !popover.shown);
    if (shown) waiting?.popover.hide();
    const visit = shown ?? waiting;
    if (!visit || (shown && shown.popover.targetEl !== targetEl))
      return this.#start(hoverParent, targetEl);
    visit.subscriptions.dispose();
    visit.subscriptions = new DisposableStack();
    visit.state = this.#fresh();
    visit.popover.render(null);
    visit.popover.retarget(targetEl);
    return targetVisit(visit);
  }

  hide(hoverParent: HoverParent, targetEl?: HTMLElement): void {
    for (const { popover } of this.#under(hoverParent)) {
      if (!targetEl || popover.targetEl === targetEl) popover.hide();
    }
  }

  hideAll(): void {
    for (const { popover } of this.#visits) popover.hide();
  }

  #under(hoverParent: HoverParent): Visit<T>[] {
    return [...this.#visits].filter(
      (visit) => visit.hoverParent === hoverParent,
    );
  }

  #start(hoverParent: HoverParent, targetEl: HTMLElement): HoverVisit<T> {
    const popover = this.#openPopover(hoverParent, targetEl);
    const visit: Visit<T> = {
      hoverParent,
      popover,
      window: targetEl.win,
      subscriptions: new DisposableStack(),
      state: this.#fresh(),
    };
    this.#visits.add(visit);
    popover.register(() => {
      visit.subscriptions.dispose();
      this.#visits.delete(visit);
    });
    return targetVisit(visit);
  }
}

function targetVisit<T>({
  popover,
  subscriptions,
  state,
}: Visit<T>): HoverVisit<T> {
  return { popover, subscriptions, state };
}
