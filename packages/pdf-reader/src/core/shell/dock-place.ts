export type ListPlace = "auto" | "beside" | "over";

export interface ListWant {
  readonly width: number;
  readonly place: ListPlace;
}

export const MIN_LIST_PX = 200;

/** Text at the width of the page stays larger than about 8.5 px. */
const COMFORTABLE_PAPER_PX = 540;
const LEAST_PAPER_PX = 360;

/** 368 fits tabs for a finger, the name of the open one, the pin and Close. */
export const firstListWidth = (touchScreen: boolean): number =>
  touchScreen ? 368 : 280;

/** What a press on the pin does. */
export type PinPress = "pin" | "unpin" | "ask-for-room";

export const pinPress = (docked: boolean, fits: boolean): PinPress =>
  docked ? "unpin" : fits ? "pin" : "ask-for-room";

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
    pane - list >= (place === "auto" ? COMFORTABLE_PAPER_PX : LEAST_PAPER_PX)
  );
}
