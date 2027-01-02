export type ListPlace = "auto" | "beside" | "over";

export interface ListWant {
  readonly width: number;
  readonly place: ListPlace;
}

export const MIN_LIST_PX = 200;

const COMFORTABLE_PAPER_PX = 540;
const LEAST_PAPER_PX = 360;

export const firstListWidth = (touchScreen: boolean): number =>
  touchScreen ? 368 : 280;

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
