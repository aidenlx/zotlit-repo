import type { Size } from "#/core/shell/state.ts";

const WIDE_FROM_PX = 500;

export interface Turn {
  readonly onSide: boolean;
  readonly width: number;
}

/** The keyboard takes height and turns nothing. */
export function turnOf(
  area: {
    readonly width: number;
    readonly height: number;
    readonly keyboard: number;
  },
  last: Turn | null,
): Turn {
  const { width, height, keyboard } = area;
  if (keyboard > 0 && last?.width === width) return last;
  return { onSide: width > height + keyboard, width };
}

export function sizeOf(area: {
  readonly width: number;
  readonly phone: Turn | null;
  readonly fitsList: boolean;
}): Size | null {
  const { width, phone, fitsList } = area;
  if (width === 0) return null;
  if (phone) return phone.onSide ? "side" : "phone";
  if (width < WIDE_FROM_PX) return "narrow";
  return fitsList ? "roomy" : "tight";
}
