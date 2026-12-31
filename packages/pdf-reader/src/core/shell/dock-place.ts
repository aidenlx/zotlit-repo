/** `null`: the person chose no place, so the room decides. `over`: over the paper, also with room beside it. */
export type ListPlace = "beside" | "over" | null;

export interface ListWant {
  readonly width: number;
  readonly place: ListPlace;
}

export const MIN_LIST_PX = 200;

/** Text at the width of the page stays larger than about 8.5 px. */
const COMFORTABLE_PAPER_PX = 540;
const LEAST_PAPER_PX = 360;

/** With a finger the four tabs, the longest name of a tab, the pin and Close need more room. */
export const firstListWidth = (touchScreen: boolean): number =>
  touchScreen ? 368 : 280;

export const maxListWidth = (pane: number, docked: boolean): number => {
  const half = Math.floor(pane / 2);
  return Math.max(
    MIN_LIST_PX,
    docked ? Math.min(half, pane - LEAST_PAPER_PX) : half,
  );
};

export function fitsBeside(pane: number, { width, place }: ListWant): boolean {
  const list = Math.max(
    MIN_LIST_PX,
    Math.min(width, maxListWidth(pane, false)),
  );
  return (
    pane - list >= (place === null ? COMFORTABLE_PAPER_PX : LEAST_PAPER_PX)
  );
}
