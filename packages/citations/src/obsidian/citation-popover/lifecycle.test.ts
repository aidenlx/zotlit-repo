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
  shown = false;
  hidden = false;

  constructor(parent: HoverParent, targetEl: HTMLElement) {
    this.#parent = parent;
    this.targetEl = targetEl;
  }

  show(): void {
    this.#parent.hoverPopover?.hide();
    this.#parent.hoverPopover = this as never;
    this.shown = true;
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
    this.shown = false;
    for (const callback of this.#callbacks.splice(0)) callback();
    if (this.#parent.hoverPopover === (this as never))
      this.#parent.hoverPopover = null;
  }
}

describe("Citation Popover visits", () => {
  it("moves a popover that still waits to open to a new target in the same window", () => {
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

  it("keeps the shown popover on its citation until the popover of the next one shows", () => {
    const run = harness();
    const parent: HoverParent = { hoverPopover: null };
    const first = target("first");
    const initial = run.visits.open(parent, first);
    run.opened[0]!.show();

    const next = run.visits.open(parent, target("second", first.win));

    expect(next.popover).not.toBe(initial.popover);
    expect(run.opened[0]!.hidden).toBe(false);
    expect(run.opened[0]!.targetEl).toBe(first);
    expect(run.opened[0]!.rendered).toEqual([]);

    run.opened[1]!.show();
    expect(run.opened[0]!.hidden).toBe(true);
    expect(parent.hoverPopover).toBe(next.popover);
  });

  it("goes back to the shown popover when the pointer leaves the next citation early", () => {
    const run = harness();
    const parent: HoverParent = { hoverPopover: null };
    const first = target("first");
    const initial = run.visits.open(parent, first);
    run.opened[0]!.show();
    const next = run.visits.open(parent, target("second", first.win));

    next.popover.hide();
    const again = run.visits.open(parent, first);

    expect(again.popover).toBe(initial.popover);
    expect(run.opened).toHaveLength(2);
    expect(parent.hoverPopover).toBe(initial.popover);
  });

  it("gives each next citation its own wait while a popover is shown", () => {
    const run = harness();
    const parent: HoverParent = { hoverPopover: null };
    const first = target("first");
    run.visits.open(parent, first);
    run.opened[0]!.show();
    run.visits.open(parent, target("second", first.win));

    const third = run.visits.open(parent, target("third", first.win));

    expect(run.opened.map(({ hidden }) => hidden)).toEqual([
      false,
      true,
      false,
    ]);
    expect(third.popover).toBe(run.opened[2]);
  });

  it("hides the shown and the waiting popover of a parent together", () => {
    const run = harness();
    const parent: HoverParent = { hoverPopover: null };
    const first = target("first");
    run.visits.open(parent, first);
    run.opened[0]!.show();
    run.visits.open(parent, target("second", first.win));

    run.visits.hide(parent);

    expect(run.opened.map(({ hidden }) => hidden)).toEqual([true, true]);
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

  it("keeps a visit when hide names a different target", () => {
    const run = harness();
    const parent: HoverParent = { hoverPopover: null };
    const first = target("first");
    run.visits.open(parent, first);
    run.opened[0]!.show();

    run.visits.hide(parent, target("other", first.win));
    expect(parent.hoverPopover).not.toBeNull();

    run.visits.hide(parent, first);
    expect(parent.hoverPopover).toBeNull();
  });
});
