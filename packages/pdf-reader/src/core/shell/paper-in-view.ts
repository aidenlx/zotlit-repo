import type { Sides } from "#/core/shell/free-area.ts";

function coveredRoom(scroller: HTMLElement): number {
  return Number.parseFloat(getComputedStyle(scroller).paddingBottom);
}

export function paperInView(scroller: HTMLElement): Sides {
  const { left, top, right, bottom } = scroller.getBoundingClientRect();
  return {
    left,
    top,
    right,
    bottom: Math.max(top, bottom - coveredRoom(scroller)),
  };
}
