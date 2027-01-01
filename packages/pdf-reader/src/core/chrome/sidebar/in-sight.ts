import { clientFrame } from "#/core/viewer/client-frame.ts";

const ROOM_PX = 56;

/** The card of a canvas scales what the screen shows of the list. */
export function keepInSight(list: HTMLElement, row: Element): void {
  const { bounds: box, scale } = clientFrame(list);
  const { top, bottom } = row.getBoundingClientRect();
  const room = Math.min(ROOM_PX, box.height / 5);
  const above = top - box.top - room;
  const below = bottom - box.bottom + room;
  if (above < 0) list.scrollTop += above / scale;
  else if (below > 0) list.scrollTop += Math.min(above, below) / scale;
}

export function followInSight(list: HTMLElement, row: Element): void {
  if (!list.querySelector(":active")) keepInSight(list, row);
}
