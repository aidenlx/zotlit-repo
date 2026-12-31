export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

const WHOLE_PIXEL_ERROR = 1;

export class SafePolygon {
  #from: Point;
  #inside = true;

  constructor(from: Point) {
    this.#from = from;
  }

  rest(at: Point): void {
    this.#from = at;
    this.#inside = true;
  }

  move(to: Point, box: Box): boolean {
    const from = this.#from;
    if (to.x === from.x && to.y === from.y) return this.#inside;
    const inside = hullContains({ apex: from, box }, to, 0);
    const tooSmallToJudge =
      !inside && hullContains({ apex: from, box }, to, WHOLE_PIXEL_ERROR);
    if (tooSmallToJudge) return this.#inside;
    this.#from = to;
    this.#inside = inside;
    return inside;
  }
}

/**
 * The convex hull of a point and a box is the union of the copies of the box
 * that shrink onto the point, at each scale from 0 to 1. So the hull contains a
 * point when one scale puts it inside all 4 sides.
 */
function hullContains(
  { apex, box }: { readonly apex: Point; readonly box: Box },
  point: Point,
  margin: number,
): boolean {
  let minScale = 0;
  let maxScale = 1;
  for (const [toSide, toPoint] of [
    [box.left - apex.x, point.x - apex.x],
    [apex.x - box.right, apex.x - point.x],
    [box.top - apex.y, point.y - apex.y],
    [apex.y - box.bottom, apex.y - point.y],
  ] as const) {
    const limit = toPoint + margin;
    if (toSide > 0) maxScale = Math.min(maxScale, limit / toSide);
    else if (toSide < 0) minScale = Math.max(minScale, limit / toSide);
    else if (limit < 0) return false;
  }
  return minScale <= maxScale;
}
