const ROOM_PX = 56;

export function keepInSight(list: HTMLElement, row: Element): void {
  const box = list.getBoundingClientRect();
  const { top, bottom } = row.getBoundingClientRect();
  const room = Math.min(ROOM_PX, box.height / 5);
  const above = top - box.top - room;
  const below = bottom - box.bottom + room;
  if (above < 0) list.scrollTop += above;
  else if (below > 0) list.scrollTop += Math.min(above, below);
}

/** The row under the hand stays where it is. */
export function followInSight(list: HTMLElement, row: Element): void {
  if (!list.querySelector(":active")) keepInSight(list, row);
}
