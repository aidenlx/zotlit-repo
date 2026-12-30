/** In CSS pixels. */
export interface Sides {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/** The part of the paper where the user can see all that stands there, in the viewport of the window. */
export function freeArea(space: {
  /** The box of the paper in the viewport. */
  readonly paper: Sides;
  /** The size of the viewport. */
  readonly window: { readonly width: number; readonly height: number };
  /** What the keyboard, the safe area and the bars of the host cover, from each side of the window. */
  readonly covered: Sides;
  /** What the docked panels take, from each side of the paper. */
  readonly docked: Sides;
}): Sides {
  const { paper, window, covered, docked } = space;
  const left = Math.max(paper.left + docked.left, covered.left);
  const top = Math.max(paper.top + docked.top, covered.top);
  return {
    left,
    top,
    right: Math.max(
      left,
      Math.min(paper.right - docked.right, window.width - covered.right),
    ),
    bottom: Math.max(
      top,
      Math.min(paper.bottom - docked.bottom, window.height - covered.bottom),
    ),
  };
}
