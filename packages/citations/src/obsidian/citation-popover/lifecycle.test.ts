import { Effect } from "effect";
import type { HoverParent } from "obsidian";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import type { CitationHoverPopover, PointerRelease } from "./popover.ts";
import { HoverVisits } from "./visits.ts";

function target(id: string, win: Window = {} as Window): HTMLElement {
  return Object.assign(new EventTarget(), {
    id,
    win,
    isConnected: true,
  }) satisfies Partial<HTMLElement> as HTMLElement;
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
  const start = (hoverParent: HoverParent, targetEl: HTMLElement) =>
    visits.open({
      event: { clientX: 0, clientY: 0 } as MouseEvent,
      hoverParent,
      targetEl,
    });
  return {
    visits,
    opened,
    open: (hoverParent: HoverParent, targetEl: HTMLElement) =>
      Effect.runSync(start(hoverParent, targetEl))!,
    hoverOnTheWay(hoverParent: HoverParent, targetEl: HTMLElement) {
      opened[0]!.approached = true;
      return Effect.runPromise(start(hoverParent, targetEl));
    },
  };
}

class FakePopover {
  targetEl: HTMLElement;
  readonly rendered: ReactNode[] = [];
  readonly retargeted: HTMLElement[] = [];
  readonly #callbacks: Array<() => void> = [];
  readonly #parent: HoverParent;
  readonly #waiting = new Set<(release: PointerRelease) => void>();
  approached = false;
  hidden = false;

  constructor(parent: HoverParent, targetEl: HTMLElement) {
    this.#parent = parent;
    this.targetEl = targetEl;
    parent.hoverPopover = this as never;
  }

  register(callback: () => void): void {
    this.#callbacks.push(callback);
  }

  onRelease(callback: (release: PointerRelease) => void): () => void {
    this.#waiting.add(callback);
    return () => this.#waiting.delete(callback);
  }

  release(release: PointerRelease = "released"): void {
    this.approached = false;
    for (const callback of this.#waiting) callback(release);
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
    this.release("closed");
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
    const initial = run.open(parent, first);
    initial.subscriptions.defer(disposed);

    const current = run.open(parent, second);

    expect(current.popover).toBe(initial.popover);
    expect(current.state).toEqual({ generation: 2 });
    expect(disposed).toHaveBeenCalledOnce();
    expect(run.opened[0]!.rendered).toEqual([null]);
    expect(run.opened[0]!.retargeted).toEqual([second]);
  });

  it("keeps the content on a return to the target of the popover", () => {
    const run = harness();
    const parent: HoverParent = { hoverPopover: null };
    const first = target("first");
    const initial = run.open(parent, first);

    const again = run.open(parent, first);

    expect(again.popover).toBe(initial.popover);
    expect(again.state).toBe(initial.state);
    expect(run.opened[0]!.rendered).toEqual([]);
    expect(run.opened[0]!.retargeted).toEqual([first]);
  });

  it("answers a citation on the way to the popover when the pointer stops there", async () => {
    const run = harness();
    const parent: HoverParent = { hoverPopover: null };
    const first = target("first");
    const second = target("second", first.win);
    run.open(parent, first);

    const passed = run.hoverOnTheWay(parent, second);
    expect(run.opened[0]!.targetEl).toBe(first);
    expect(run.opened[0]!.rendered).toEqual([]);
    run.opened[0]!.release();

    expect((await passed)?.popover).toBe(run.opened[0]);
    expect(run.opened[0]!.targetEl).toBe(second);
  });

  it("forgets a citation that the pointer crosses on the way to the popover", async () => {
    const run = harness();
    const parent: HoverParent = { hoverPopover: null };
    const first = target("first");
    const second = target("second", first.win);
    run.open(parent, first);

    const passed = run.hoverOnTheWay(parent, second);
    second.dispatchEvent(new Event("mouseleave"));
    run.opened[0]!.release();

    expect(await passed).toBeNull();
    expect(run.opened[0]!.targetEl).toBe(first);
  });

  it.each([
    [
      "its target is gone",
      (popover: FakePopover, el: HTMLElement) => {
        Object.assign(el, { isConnected: false });
        popover.release();
      },
    ],
    ["the popover closes", (popover: FakePopover) => popover.hide()],
  ])("opens nothing for a citation that waits when %s", async (_when, end) => {
    const run = harness();
    const parent: HoverParent = { hoverPopover: null };
    const first = target("first");
    const second = target("second", first.win);
    run.open(parent, first);

    const passed = run.hoverOnTheWay(parent, second);
    end(run.opened[0]!, second);

    expect(await passed).toBeNull();
    expect(run.opened).toHaveLength(1);
  });

  it("replaces a visit when its target moves to another window", () => {
    const run = harness();
    const parent: HoverParent = { hoverPopover: null };
    const first = run.open(parent, target("first"));
    const second = run.open(parent, target("second"));

    expect(first.popover).not.toBe(second.popover);
    expect(run.opened[0]!.hidden).toBe(true);
    expect(run.opened[1]!.hidden).toBe(false);
  });

  it("keeps a visit when hide names a different target", () => {
    const run = harness();
    const parent: HoverParent = { hoverPopover: null };
    const first = target("first");
    run.open(parent, first);

    run.visits.hide(parent, target("other", first.win));
    expect(parent.hoverPopover).not.toBeNull();

    run.visits.hide(parent, first);
    expect(parent.hoverPopover).toBeNull();
  });
});
