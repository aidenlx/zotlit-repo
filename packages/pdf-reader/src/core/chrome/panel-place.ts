import type { PopoverPlace, PopoverRect } from "#/core/host.ts";

export const GAP = 8;

export const withinPane =
  (place: PopoverPlace, pane: () => PopoverRect): PopoverPlace =>
  (request) => {
    const { left, ...rest } = place(request);
    const sides = pane();
    const most = sides.right - GAP - request.width;
    return { ...rest, left: Math.max(sides.left + GAP, Math.min(left, most)) };
  };

export const byMark =
  (free: PopoverRect): PopoverPlace =>
  ({ anchor, width, height }) => {
    const first = free.top + GAP;
    const last = free.bottom - GAP - height;
    const under = anchor.bottom + GAP;
    const over = anchor.top - GAP - height;
    const top = under > last && over >= first ? over : under;
    return {
      left: (anchor.left + anchor.right - width) / 2,
      top: Math.max(first, Math.min(top, last)),
    };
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
