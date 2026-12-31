import type { PopoverPlace, PopoverRect } from "#/core/host.ts";

export const GAP = 8;

/** Keeps what `place` gives between the sides of a pane. */
export const withinPane =
  (place: PopoverPlace, pane: () => PopoverRect): PopoverPlace =>
  (request) => {
    const { left, ...rest } = place(request);
    const sides = pane();
    const most = sides.right - GAP - request.width;
    return { ...rest, left: Math.max(sides.left + GAP, Math.min(left, most)) };
  };

export const besideRail: PopoverPlace = ({ anchor, width, height }) => {
  const before = anchor.left - GAP - width;
  return {
    left: before >= GAP ? before : anchor.right + GAP,
    top: Math.max(GAP, anchor.bottom - height),
  };
};

export const overBar: PopoverPlace = ({ anchor, width, height }) => ({
  left: Math.max(GAP, anchor.right - width),
  top: Math.max(GAP, anchor.top - GAP - height),
});
