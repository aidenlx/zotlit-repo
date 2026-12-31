import type { PopoverPlace } from "#/core/host.ts";

export const GAP = 8;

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
