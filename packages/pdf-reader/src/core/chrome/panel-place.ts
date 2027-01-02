import type { PopoverPlace, PopoverRect } from "#/core/host.ts";
import type { Edge } from "#/core/shell/edge.ts";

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

export const besideBar =
  (
    side: Edge,
    { bar, pane }: Readonly<Record<"bar" | "pane", () => PopoverRect>>,
  ): PopoverPlace =>
  ({ anchor, width, height }) => {
    const edges = bar();
    const room = pane();
    const left = (anchor.left + anchor.right - width) / 2;
    const top = Math.max(
      room.top + GAP,
      Math.min(
        (anchor.top + anchor.bottom - height) / 2,
        room.bottom - GAP - height,
      ),
    );
    switch (side) {
      case "top":
        return { left, top: edges.top - GAP - height };
      case "bottom":
        return { left, top: edges.bottom + GAP };
      case "left":
        return { left: edges.left - GAP - width, top };
      case "right":
        return { left: edges.right + GAP, top };
    }
  };
