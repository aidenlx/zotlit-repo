export type Detent = "closed" | "half" | "full";

export type SheetDetents = readonly [Detent, ...Detent[]];

export type SheetHeights = Readonly<Record<Exclude<Detent, "closed">, number>>;

export interface DragSample {
  readonly atMs: number;
  readonly dy: number;
}

const FLICK_PX_PER_MS = 0.5;
const VELOCITY_WINDOW_MS = 100;

export function releaseVelocity(
  samples: readonly DragSample[],
  release: DragSample,
): number {
  const first = samples.find(
    ({ atMs }) =>
      atMs >= release.atMs - VELOCITY_WINDOW_MS && atMs < release.atMs,
  );
  return first ? (release.dy - first.dy) / (release.atMs - first.atMs) : 0;
}

export function settle({
  detents,
  heights,
  from,
  dy,
  velocity,
}: {
  readonly detents: SheetDetents;
  readonly heights: SheetHeights;
  readonly from: Detent;
  readonly dy: number;
  readonly velocity: number;
}): Detent {
  const heightOf = (detent: Detent) =>
    detent === "closed" ? 0 : heights[detent];
  const nearest = (reach: readonly Detent[], height: number) =>
    reach.reduce((best, detent) =>
      Math.abs(heightOf(detent) - height) < Math.abs(heightOf(best) - height)
        ? detent
        : best,
    );
  const start = heightOf(from);
  if (Math.abs(velocity) > FLICK_PX_PER_MS) {
    const ahead = detents.filter((detent) =>
      velocity > 0 ? heightOf(detent) < start : heightOf(detent) > start,
    );
    return nearest(ahead.length > 0 ? ahead : detents, start);
  }
  return nearest(detents, start - dy);
}
