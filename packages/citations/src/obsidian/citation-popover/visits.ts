import type { CitationHoverRequest } from "#obsidian/citekey-navigation/index.ts";
import { Effect } from "effect";
import type { Component, HoverParent } from "obsidian";
import type { ReactNode } from "react";

import { CitationHoverPopover } from "./popover.ts";
import type { Point } from "./safe-polygon.ts";

export type HoverPopoverFactory = (
  parent: HoverParent,
  target: HTMLElement,
  pointer: Point,
) => CitationHoverPopover;

type Hover = Pick<CitationHoverRequest, "event" | "hoverParent" | "targetEl">;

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
  popover: CitationHoverPopover;
  window: Window;
  subscriptions: DisposableStack;
  state: T;
}

export class HoverVisits<T> {
  readonly #visits = new Map<HoverParent, Visit<T>>();
  readonly #fresh;
  readonly #openPopover;

  constructor(
    fresh: () => T,
    openPopover: HoverPopoverFactory = (parent, target, pointer) =>
      new CitationHoverPopover(parent, target, pointer),
  ) {
    this.#fresh = fresh;
    this.#openPopover = openPopover;
  }

  open(hover: Hover): Effect.Effect<HoverVisit<T> | null> {
    const { hoverParent, targetEl } = hover;
    return Effect.callback((resume) => {
      const popover = this.#visits.get(hoverParent)?.popover;
      if (!popover?.approached || popover.targetEl === targetEl) {
        resume(Effect.succeed(this.#start(hover)));
        return;
      }
      const wait = new DisposableStack();
      const end = (visit: HoverVisit<T> | null) => {
        wait.dispose();
        resume(Effect.succeed(visit));
      };
      const leave = () => end(null);
      targetEl.addEventListener("mouseleave", leave);
      wait.defer(() => targetEl.removeEventListener("mouseleave", leave));
      wait.defer(
        popover.onRelease((release) => {
          const hovered = release === "released" && targetEl.isConnected;
          end(hovered ? this.#start(hover) : null);
        }),
      );
      return Effect.sync(() => wait.dispose());
    });
  }

  #start({ hoverParent, targetEl, event }: Hover): HoverVisit<T> {
    let visit = this.#visits.get(hoverParent);
    if (visit && visit.window !== targetEl.win) {
      visit.popover.hide();
      visit = undefined;
    }
    if (!visit) {
      const popover = this.#openPopover(hoverParent, targetEl, {
        x: event.clientX,
        y: event.clientY,
      });
      const opened: Visit<T> = {
        popover,
        window: targetEl.win,
        subscriptions: new DisposableStack(),
        state: this.#fresh(),
      };
      this.#visits.set(hoverParent, opened);
      popover.register(() => {
        opened.subscriptions.dispose();
        if (this.#visits.get(hoverParent) === opened) {
          this.#visits.delete(hoverParent);
        }
      });
      return targetVisit(opened);
    }
    visit.subscriptions.dispose();
    visit.subscriptions = new DisposableStack();
    if (visit.popover.targetEl !== targetEl) {
      visit.state = this.#fresh();
      visit.popover.render(null);
    }
    visit.popover.retarget(targetEl);
    return targetVisit(visit);
  }

  hide(hoverParent: HoverParent, targetEl?: HTMLElement): void {
    const popover = this.#visits.get(hoverParent)?.popover;
    if (popover && (!targetEl || popover.targetEl === targetEl)) popover.hide();
  }

  hideAll(): void {
    for (const { popover } of this.#visits.values()) popover.hide();
  }
}

function targetVisit<T>({
  popover,
  subscriptions,
  state,
}: Visit<T>): HoverVisit<T> {
  return { popover, subscriptions, state };
}
