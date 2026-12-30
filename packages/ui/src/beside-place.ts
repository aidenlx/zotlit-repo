export function besidePlace({
  box,
  rowTop,
  bounds,
  gap,
  width,
  height,
}: {
  readonly box: Pick<DOMRect, "left" | "right" | "top" | "bottom" | "height">;
  readonly rowTop: number;
  readonly bounds: { readonly left: number; readonly right: number };
  readonly gap: number;
  readonly width: number;
  readonly height: number;
}): { readonly left: number; readonly top: number } {
  const shown = Math.min(height, box.height);
  const leftRoom = box.left - bounds.left;
  const rightRoom = bounds.right - box.right;
  const left = leftRoom >= rightRoom ? box.left - gap - width : box.right + gap;
  return {
    left: Math.max(bounds.left, Math.min(left, bounds.right - width)),
    top: Math.max(box.top, Math.min(rowTop, box.bottom - shown)),
  };
}
