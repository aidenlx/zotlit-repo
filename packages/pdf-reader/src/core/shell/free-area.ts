export interface Sides {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export function freeArea(space: {
  readonly paper: Sides;
  readonly window: { readonly width: number; readonly height: number };
  readonly covered: Sides;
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
