import type { PopoverPlace } from "#/core/host.ts";

const GAP = 8;

/** Away from the edge of the pane, with the lower edge of the button. */
export const besideRail: PopoverPlace = ({ anchor, width, height }) => {
  const before = anchor.left - GAP - width;
  return {
    left: before >= GAP ? before : anchor.right + GAP,
    top: Math.max(GAP, anchor.bottom - height),
  };
};
