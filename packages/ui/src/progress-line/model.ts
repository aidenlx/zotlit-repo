export type ProgressStep = "previous" | "next" | "first" | "last";

export type Orientation = "horizontal" | "vertical";

export interface Grip {
  readonly track: number;
  readonly thumb: number;
  readonly pointerInThumb: number;
}

export function gripOf(at: {
  readonly pointer: number;
  readonly track: number;
  readonly thumb: { readonly start: number; readonly length: number };
}): Grip {
  const { pointer, track, thumb } = at;
  const inside = pointer - thumb.start;
  const onThumb = inside >= 0 && inside <= thumb.length;
  return {
    track,
    thumb: thumb.length,
    pointerInThumb: onThumb ? inside : thumb.length / 2,
  };
}

export function progressAt(
  pointer: number,
  { track, thumb, pointerInThumb }: Grip,
): number {
  const room = track - thumb;
  if (room <= 0) return 0;
  return Math.max(0, Math.min(1, (pointer - pointerInThumb) / room));
}

const KEYS: Partial<Record<string, ProgressStep>> = {
  ArrowUp: "previous",
  ArrowLeft: "previous",
  PageUp: "previous",
  ArrowDown: "next",
  ArrowRight: "next",
  PageDown: "next",
  Home: "first",
  End: "last",
};

const TURNED: Partial<Record<string, string>> = {
  ArrowLeft: "ArrowRight",
  ArrowRight: "ArrowLeft",
};

export function stepAfterKey(
  key: string,
  direction: "ltr" | "rtl",
): ProgressStep | null {
  const read = direction === "rtl" ? (TURNED[key] ?? key) : key;
  return KEYS[read] ?? null;
}
