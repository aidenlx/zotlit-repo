import type { SidePlace } from "@zotlit/ui/side-place.ts";
import { sidePlace } from "@zotlit/ui/side-place.ts";

type SidePlaceInput = Parameters<typeof sidePlace>[0];

export interface PopoverPlace extends SidePlace {
  readonly scrollsWhole: boolean;
}

const SEARCH_FIELD = 52;
const TOUCH_ROW = 44;
const LEAST_HEIGHT = SEARCH_FIELD + 3 * TOUCH_ROW;
const HEIGHT_WITH_FIXED_ROWS = LEAST_HEIGHT + 4 * TOUCH_ROW;

const overAnchor = ({ top, bottom }: SidePlaceInput["free"]): SidePlace => ({
  side: "above",
  edge: bottom,
  room: bottom - top,
});

export function popoverPlace(input: SidePlaceInput): PopoverPlace {
  const { free, height } = input;
  const beside = sidePlace(input);
  const place =
    beside.room < Math.min(height, LEAST_HEIGHT) ? overAnchor(free) : beside;
  return {
    ...place,
    scrollsWhole: place.room < Math.min(height, HEIGHT_WITH_FIXED_ROWS),
  };
}
