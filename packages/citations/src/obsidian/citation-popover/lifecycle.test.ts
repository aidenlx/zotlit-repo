import type { HoverParent } from "obsidian";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import type { CitationHoverPopover } from "./popover.ts";
import { HoverVisits } from "./visits.ts";

function target(id: string, win: Window = {} as Window): HTMLElement {
  return { id, win } satisfies Partial<HTMLElement> as HTMLElement;
}

function harness() {
  const opened: FakePopover[] = [];
  let generation = 0;
  const visits = new HoverVisits(
    () => ({ generation: ++generation }),
    (parent, targetEl) => {
      const popover = new FakePopover(parent, targetEl);
      opened.push(popover);
      return popover as FakePopover & CitationHoverPopover;
    },
  );
  return { visits, opened };
}

class FakePopover {
  targetEl: HTMLElement;
  readonly rendered: ReactNode[] = [];
  readonly retargeted: HTMLElement[] = [];
  readonly #callbacks: Array<() => void> = [];
  readonly #parent: HoverParent;
  hidden = false;

  constructor(parent: HoverParent, targetEl: HTMLElement) {
    this.#parent = parent;
    this.targetEl = targetEl;
    parent.hoverPopover = this as never;
  }

  register(callback: () => void): void {
    this.#callbacks.push(callback);
  }

  render(content: ReactNode): boolean {
    this.rendered.push(content);
    return true;
  }

  retarget(targetEl: HTMLElement): void {
    this.targetEl = targetEl;
    this.retargeted.push(targetEl);
  }

  hide(): void {
    if (this.hidden) return;
    this.hidden = true;
    for (const callback of this.#callbacks.splice(0)) callback();
    this.#parent.hoverPopover = null;
  }
}

describe("Citation Popover visits", () => {
  it("reuses one popover for a new target in the same window", () => {
    const run = harness();
    const parent: HoverParent = { hoverPopover: null };
    const win = {} as Window;
    const first = target("first", win);
    const second = target("second", win);
    const disposed = vi.fn();
    const initial = run.visits.open(parent, first);
    initial.subscriptions.defer(disposed);

    const current = run.visits.open(parent, second);

    expect(current.popover).toBe(initial.popover);
    expect(current.state).toEqual({ generation: 2 });
    expect(disposed).toHaveBeenCalledOnce();
    expect(run.opened[0]!.rendered).toEqual([null]);
    expect(run.opened[0]!.retargeted).toEqual([second]);
  });

  it("replaces a visit when its target moves to another window", () => {
    const run = harness();
    const parent: HoverParent = { hoverPopover: null };
    const first = run.visits.open(parent, target("first"));
    const second = run.visits.open(parent, target("second"));

    expect(first.popover).not.toBe(second.popover);
    expect(run.opened[0]!.hidden).toBe(true);
    expect(run.opened[1]!.hidden).toBe(false);
  });

  it("isolates owners and disposes each owner's subscriptions", () => {
    const run = harness();
    const firstOwner: HoverParent = { hoverPopover: null };
    const secondOwner: HoverParent = { hoverPopover: null };
    const firstDisposed = vi.fn();
    const secondDisposed = vi.fn();
    run.visits
      .open(firstOwner, target("first"))
      .subscriptions.defer(firstDisposed);
    run.visits
      .open(secondOwner, target("second"))
      .subscriptions.defer(secondDisposed);

    run.visits.hideAll();

    expect(firstDisposed).toHaveBeenCalledOnce();
    expect(secondDisposed).toHaveBeenCalledOnce();
    expect(firstOwner.hoverPopover).toBeNull();
    expect(secondOwner.hoverPopover).toBeNull();
  });

  it("keeps a visit when hide names a different target", () => {
    const run = harness();
    const parent: HoverParent = { hoverPopover: null };
    const first = target("first");
    run.visits.open(parent, first);

    run.visits.hide(parent, target("other", first.win));
    expect(parent.hoverPopover).not.toBeNull();

    run.visits.hide(parent, first);
    expect(parent.hoverPopover).toBeNull();
  });
});
