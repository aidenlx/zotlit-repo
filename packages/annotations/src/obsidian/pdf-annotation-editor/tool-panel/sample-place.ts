type Box = Pick<DOMRect, "left" | "right" | "top" | "bottom">;

const GAP_PX = 8;

const between = (value: number, first: number, last: number) =>
  Math.max(first, Math.min(value, last));

export function samplePlace({
  panel,
  pane,
  width,
  height,
}: {
  readonly panel: Box;
  readonly pane: Box;
  readonly width: number;
  readonly height: number;
}): { readonly left: number; readonly top: number } {
  const first = { left: pane.left + GAP_PX, top: pane.top + GAP_PX };
  const last = {
    left: pane.right - GAP_PX - width,
    top: pane.bottom - GAP_PX - height,
  };
  const middle = between(
    (panel.left + panel.right - width) / 2,
    first.left,
    last.left,
  );
  const over = panel.top - GAP_PX - height;
  if (over >= first.top) return { left: middle, top: over };
  const under = panel.bottom + GAP_PX;
  if (under <= last.top) return { left: middle, top: under };
  const after = panel.right + GAP_PX;
  return {
    left: after <= last.left ? after : panel.left - GAP_PX - width,
    top: between(panel.top, first.top, last.top),
  };
}
