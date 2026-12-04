import type { Suggestion } from "#core/language/index.ts";
import type { Rect } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import type {
  OpenTemplateHover,
  TemplateHoverCandidate,
  TemplateHoverCard,
} from "./hover-visit.ts";
import { TemplateHoverVisit, TEMPLATE_HOVER_WAIT_TIME } from "./hover-visit.ts";
import {
  pointerOverTemplateRange,
  templateHoverAnchor,
  templateHoverFacts,
  templateHoverTop,
} from "./hover.tsx";

const target = (name: string): HTMLElement =>
  stubService<HTMLElement>("HTMLElement", { dataset: { name } });
const node = (name: string): Node =>
  ({ nodeName: name }) satisfies Partial<Node> as Node;
const timers: object = {
  setTimeout: (callback: () => void, delay?: number) =>
    globalThis.setTimeout(callback, delay),
  clearTimeout: (timer: ReturnType<typeof globalThis.setTimeout>) =>
    globalThis.clearTimeout(timer),
};
const win = timers as Window;

const option = (label: string): Suggestion =>
  ({ label, detail: `${label} detail` }) as Suggestion;

const candidate = (
  name: string,
  from: number,
  to: number,
): TemplateHoverCandidate => ({
  target: target(name),
  range: { from, to },
  option: option(name),
  win,
});

class FakeCard implements TemplateHoverCard {
  shown = false;
  target: HTMLElement;
  readonly rendered: Suggestion[] = [];
  readonly retargeted: HTMLElement[] = [];
  readonly inside = new Set<Node>();
  hidden = false;
  readonly close: () => void;

  constructor(initial: TemplateHoverCandidate, close: () => void) {
    this.target = initial.target;
    this.close = close;
  }

  retarget(next: HTMLElement): void {
    this.target = next;
    this.retargeted.push(next);
  }

  render(next: Suggestion): void {
    this.rendered.push(next);
  }

  hide(): void {
    this.hidden = true;
    this.close();
  }

  contains(current: Node): boolean {
    return this.inside.has(current);
  }
}

function harness() {
  const cards: FakeCard[] = [];
  const open: OpenTemplateHover = (initial, close) => {
    const card = new FakeCard(initial, close);
    cards.push(card);
    return card;
  };
  return { visit: new TemplateHoverVisit(open), cards };
}

afterEach(() => vi.useRealTimers());

describe("Template Hover presentation", () => {
  it("chooses the path, display label, and label in that order", () => {
    expect(
      templateHoverFacts({
        label: "label",
        displayLabel: "display",
        path: "zt.title",
        type: "string",
        detail: "Title",
        syntax: "{{ zt.title }}",
        example: "A study",
      } as Suggestion),
    ).toEqual({
      title: "zt.title",
      type: "string",
      detail: "Title",
      syntax: "{{ zt.title }}",
      example: "A study",
    });
    expect(
      templateHoverFacts({
        label: "label",
        displayLabel: "display",
        detail: "Detail",
      } as Suggestion).title,
    ).toBe("display");
    expect(
      templateHoverFacts({ label: "label", detail: "Detail" } as Suggestion)
        .title,
    ).toBe("label");
  });

  it("anchors to the first wrapped box and clears the anchor without one", () => {
    const box = { left: 10, right: 30, top: 20, bottom: 40 } as Rect;
    expect(templateHoverAnchor(box)).toEqual({ x: 10, y: 30 });
    expect(templateHoverAnchor(null)).toBeNull();
  });

  it.each([
    [{ top: 50, bottom: 70, height: 20 }, 44],
    [{ top: -10, bottom: 10, height: 20 }, -4],
    [{ top: 25, bottom: 35, height: 10 }, null],
  ] as const)("places a card with box %o at %s", (card, top) => {
    const box = { left: 10, right: 30, top: 20, bottom: 40 } as Rect;
    expect(templateHoverTop(box, card)).toBe(top);
  });

  it("accepts only points inside the token's wrapped bounds", () => {
    const start = { left: 10, right: 20, top: 20, bottom: 40 } as Rect;
    const end = { left: 50, right: 60, top: 20, bottom: 40 } as Rect;
    expect(
      pointerOverTemplateRange(start, end, { clientX: 30, clientY: 30 }),
    ).toBe(true);
    expect(
      pointerOverTemplateRange(start, end, { clientX: 61, clientY: 30 }),
    ).toBe(false);
    expect(
      pointerOverTemplateRange(null, end, { clientX: 30, clientY: 30 }),
    ).toBe(false);
  });
});

describe("Template Hover visit", () => {
  it("opens once and recognizes every position in the shown range", () => {
    const run = harness();
    const first = candidate("zt.title", 3, 11);

    run.visit.visit(first);

    expect(run.cards).toHaveLength(1);
    expect(run.visit.range).toEqual({ from: 3, to: 11 });
    expect(run.visit.holds(first.target, 3)).toBe(true);
    expect(run.visit.holds(first.target, 11)).toBe(true);
    expect(run.visit.holds(first.target, 12)).toBe(false);
  });

  it("updates a pending card without restarting its opening deadline", () => {
    const run = harness();
    run.visit.visit(candidate("zt", 3, 5));
    const next = candidate("zt.title", 3, 11);

    run.visit.visit(next);

    expect(run.cards).toHaveLength(1);
    expect(run.cards[0]!.rendered).toEqual([next.option]);
    expect(run.visit.range).toEqual(next.range);
  });

  it("waits before swapping a visible card", () => {
    vi.useFakeTimers();
    const run = harness();
    run.visit.visit(candidate("zt", 3, 5));
    run.cards[0]!.shown = true;
    const next = candidate("zt.title", 3, 11);

    run.visit.visit(next);
    vi.advanceTimersByTime(TEMPLATE_HOVER_WAIT_TIME - 1);
    expect(run.cards[0]!.rendered).toEqual([]);
    vi.advanceTimersByTime(1);

    expect(run.cards[0]!.rendered).toEqual([next.option]);
    expect(run.visit.range).toEqual(next.range);
  });

  it("restarts the swap wait for a third token", () => {
    vi.useFakeTimers();
    const run = harness();
    const first = candidate("first", 0, 4);
    const second = candidate("second", 5, 9);
    const third = candidate("third", 10, 14);
    run.visit.visit(first);
    run.cards[0]!.shown = true;
    run.visit.visit(second);
    vi.advanceTimersByTime(200);

    run.visit.visit(third);
    vi.advanceTimersByTime(299);
    expect(run.cards[0]!.rendered).toEqual([]);
    vi.advanceTimersByTime(1);

    expect(run.cards[0]!.rendered).toEqual([third.option]);
  });

  it("retargets and repositions from the current range through repeated swaps", () => {
    vi.useFakeTimers();
    const run = harness();
    const first = candidate("first", 0, 4);
    const second = candidate("second", 5, 9);
    const boxes = new Map([
      [0, { left: 100, right: 116, top: 10, bottom: 30 } as Rect],
      [5, { left: 140, right: 160, top: 50, bottom: 70 } as Rect],
    ]);
    const card = { top: 500, bottom: 600, height: 100 };
    run.visit.visit(first);
    run.cards[0]!.shown = true;

    for (const next of [second, first, second, first]) {
      run.visit.visit(next);
      vi.advanceTimersByTime(TEMPLATE_HOVER_WAIT_TIME);
      const box = boxes.get(run.visit.range!.from)!;
      expect(run.cards[0]!.target).toBe(next.target);
      expect(templateHoverAnchor(box)).toEqual({
        x: box.left,
        y: (box.top + box.bottom) / 2,
      });
      expect(templateHoverTop(box, card)).toBe(box.bottom + 4);
    }

    expect(run.cards[0]!.retargeted).toEqual([
      second.target,
      first.target,
      second.target,
      first.target,
    ]);
  });

  it("cancels a pending swap on the shown range or an off-token rest", () => {
    vi.useFakeTimers();
    const run = harness();
    const first = candidate("first", 0, 4);
    run.visit.visit(first);
    run.cards[0]!.shown = true;
    run.visit.visit(candidate("second", 5, 9));

    run.visit.visit({ ...first, target: target("first-again") });
    vi.runAllTimers();
    expect(run.cards[0]!.rendered).toEqual([]);

    run.visit.visit(candidate("second", 5, 9));
    run.visit.rest(null);
    vi.runAllTimers();
    expect(run.cards[0]!.rendered).toEqual([]);
  });

  it("waits a full interval after an off-token rest before it swaps", () => {
    vi.useFakeTimers();
    const run = harness();
    const first = candidate("first", 0, 4);
    const second = candidate("second", 5, 9);
    run.visit.visit(first);
    run.cards[0]!.shown = true;
    run.visit.visit(second);
    vi.advanceTimersByTime(200);
    run.visit.rest(null);
    vi.advanceTimersByTime(100);

    run.visit.visit(second);
    vi.advanceTimersByTime(TEMPLATE_HOVER_WAIT_TIME - 1);
    expect(run.cards[0]!.rendered).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(run.cards[0]!.rendered).toEqual([second.option]);
  });

  it("keeps the card while the pointer enters its content", () => {
    const run = harness();
    run.visit.visit(candidate("zt.title", 3, 11));
    const content = node("content");
    run.cards[0]!.inside.add(content);

    run.visit.leave(content);
    expect(run.cards[0]!.hidden).toBe(false);

    run.visit.leave(node("outside"));
    expect(run.cards[0]!.hidden).toBe(true);
  });

  it("closes immediately, cancels a swap, and gives the next visit fresh state", () => {
    vi.useFakeTimers();
    const run = harness();
    run.visit.visit(candidate("first", 0, 4));
    run.cards[0]!.shown = true;
    run.visit.visit(candidate("second", 5, 9));

    run.visit.close();
    vi.runAllTimers();
    expect(run.cards[0]!.hidden).toBe(true);
    expect(run.cards[0]!.rendered).toEqual([]);
    expect(run.visit.range).toBeNull();

    run.visit.visit(candidate("third", 10, 14));
    expect(run.cards).toHaveLength(2);
  });

  it("drops state when Obsidian closes the card", () => {
    const run = harness();
    run.visit.visit(candidate("first", 0, 4));

    run.cards[0]!.close();

    expect(run.visit.active).toBe(false);
    expect(run.visit.range).toBeNull();
    run.visit.visit(candidate("second", 5, 9));
    expect(run.cards).toHaveLength(2);
  });
});
