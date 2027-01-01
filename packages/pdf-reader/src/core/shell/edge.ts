import type { Sides } from "#/core/shell/free-area.ts";

export const EDGES = ["top", "bottom", "left", "right"] as const;

export type Edge = (typeof EDGES)[number];

export interface BarPlace {
  readonly edge: Edge;
  readonly fractionAlongEdge: number;
}

export interface FreeAreaPoint {
  readonly left: number;
  readonly top: number;
}

export interface BarRoom {
  readonly width: number;
  readonly height: number;
  readonly rail: Sides | null;
}

export interface Size {
  readonly width: number;
  readonly height: number;
}

export interface BarExtent {
  readonly length: number;
  readonly thickness: number;
}

export const FIRST_PLACE: BarPlace = {
  edge: "bottom",
  fractionAlongEdge: 1,
};

const INSET_PX = 12;
const GAP_PX = 8;
const EDGE_HYSTERESIS_PX = 24;

export const isUpright = (edge: Edge) => edge === "left" || edge === "right";

export const placeOn = (edge: Edge): BarPlace =>
  edge === FIRST_PLACE.edge ? FIRST_PLACE : { edge, fractionAlongEdge: 0.5 };

export function longestAt(edge: Edge, { width, height, rail }: BarRoom) {
  const end = isUpright(edge)
    ? height - INSET_PX
    : rail
      ? Math.min(width - INSET_PX, rail.left - GAP_PX)
      : width - INSET_PX;
  return Math.max(0, end - INSET_PX);
}

export function sizeAt(edge: Edge, bar: BarExtent, room: BarRoom): Size {
  const length = Math.min(bar.length, longestAt(edge, room));
  return isUpright(edge)
    ? { width: bar.thickness, height: length }
    : { width: length, height: bar.thickness };
}

function cornersAtEnds(
  edge: Edge,
  bar: Size,
  { width, height, rail }: BarRoom,
): readonly [FreeAreaPoint, FreeAreaPoint] {
  const low = Math.min(height - INSET_PX, rail?.bottom ?? height) - bar.height;
  const right = Math.min(width - INSET_PX, rail?.right ?? width) - bar.width;
  const beside = rail ? Math.min(right, rail.left - GAP_PX - bar.width) : right;
  const over = rail ? rail.top - GAP_PX - bar.height : low;
  const fitsOver = over >= INSET_PX;
  const track = (
    from: FreeAreaPoint,
    to: FreeAreaPoint,
  ): readonly [FreeAreaPoint, FreeAreaPoint] => [
    from,
    { left: Math.max(from.left, to.left), top: Math.max(from.top, to.top) },
  ];
  const first = { left: INSET_PX, top: INSET_PX };
  switch (edge) {
    case "top":
      return track(first, { ...first, left: fitsOver ? right : beside });
    case "bottom": {
      const top = Math.max(INSET_PX, low);
      return track({ ...first, top }, { left: beside, top });
    }
    case "left":
      return track(first, { ...first, top: low });
    case "right": {
      const left = Math.max(INSET_PX, fitsOver ? right : beside);
      return track({ ...first, left }, { left, top: fitsOver ? over : low });
    }
  }
}

export function cornerOf(
  { edge, fractionAlongEdge }: BarPlace,
  bar: BarExtent,
  room: BarRoom,
): FreeAreaPoint {
  const [from, to] = cornersAtEnds(edge, sizeAt(edge, bar, room), room);
  return {
    left: from.left + (to.left - from.left) * fractionAlongEdge,
    top: from.top + (to.top - from.top) * fractionAlongEdge,
  };
}

function nearestEdge(
  { left, top }: FreeAreaPoint,
  room: BarRoom,
  now: Edge,
): Edge {
  const away: Readonly<Record<Edge, number>> = {
    top,
    bottom: room.height - top,
    left,
    right: room.width - left,
  };
  const nearest = EDGES.reduce((best, edge) =>
    away[edge] < away[best] ? edge : best,
  );
  return away[nearest] < away[now] - EDGE_HYSTERESIS_PX ? nearest : now;
}

export function landingPlace(
  pointer: FreeAreaPoint,
  { now, bar, room }: { now: Edge; bar: BarExtent; room: BarRoom },
): BarPlace {
  const edge = nearestEdge(pointer, room, now);
  const size = sizeAt(edge, bar, room);
  const [from, to] = cornersAtEnds(edge, size, room);
  const [middle, start, length] = isUpright(edge)
    ? [pointer.top - size.height / 2, from.top, to.top - from.top]
    : [pointer.left - size.width / 2, from.left, to.left - from.left];
  return {
    edge,
    fractionAlongEdge:
      length < 1 ? 0 : Math.min(1, Math.max(0, (middle - start) / length)),
  };
}
