import type { Size } from "#/core/shell/state.ts";

/** In CSS pixels. Under it, a pane has the layout of a small one. */
const WIDE_FROM = 500;

/** How a phone is held, and the width of its reading area at that time. */
export interface Turn {
  readonly onSide: boolean;
  readonly width: number;
}

/** The keyboard takes height and turns nothing: while it is open, only a new width is a turn. */
export function turnOf(
  area: {
    readonly width: number;
    readonly height: number;
    /** The height of the open keyboard, or 0. */
    readonly keyboard: number;
  },
  last: Turn | null,
): Turn {
  const { width, height, keyboard } = area;
  if (keyboard > 0 && last?.width === width) return last;
  return { onSide: width > height + keyboard, width };
}

/** The `size` of the `resize` event. */
export function sizeOf(area: {
  readonly width: number;
  /** The turn of a phone, or null on another device. */
  readonly phone: Turn | null;
  /** The list fits beside the paper. */
  readonly fitsList: boolean;
}): Size | null {
  const { width, phone, fitsList } = area;
  if (width === 0) return null;
  if (phone) return phone.onSide ? "side" : "phone";
  if (width < WIDE_FROM) return "narrow";
  return fitsList ? "roomy" : "tight";
}
