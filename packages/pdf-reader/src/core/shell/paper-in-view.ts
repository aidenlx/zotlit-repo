import type { Sides } from "#/core/shell/free-area.ts";

/** The part of the scroller that no bar, keyboard or safe area covers: its padding is the `--zpr-covered-room` of the shell. */
export function paperInView(scroller: HTMLElement): Sides {
  const { left, top, right, bottom } = scroller.getBoundingClientRect();
  const covered = Number.parseFloat(getComputedStyle(scroller).paddingBottom);
  return { left, top, right, bottom: Math.max(top, bottom - covered) };
}
