export type Detent = "closed" | "half" | "full";

/** The detents that a sheet allows, such as `["closed", "full"]`. */
export type SheetDetents = readonly [Detent, ...Detent[]];

export type SheetHeights = Readonly<Record<Exclude<Detent, "closed">, number>>;

export interface DragSample {
  /** In ms. */
  readonly at: number;
  /** The way from the start of the drag, in px. Down is positive. */
  readonly dy: number;
}

/** In px per ms. */
const FLICK_VELOCITY = 0.5;
const VELOCITY_WINDOW_MS = 100;

/** The velocity at the end of a drag, in px per ms. A finger that rests before it lifts has none. */
export function releaseVelocity(
  samples: readonly DragSample[],
  release: DragSample,
): number {
  const first = samples.find(
    ({ at }) => at >= release.at - VELOCITY_WINDOW_MS && at < release.at,
  );
  return first ? (release.dy - first.dy) / (release.at - first.at) : 0;
}

/** The detent that a sheet takes when a drag ends: the next one in the direction of a flick, else the nearest. */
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
  if (Math.abs(velocity) > FLICK_VELOCITY) {
    const ahead = detents.filter((detent) =>
      velocity > 0 ? heightOf(detent) < start : heightOf(detent) > start,
    );
    return nearest(ahead.length > 0 ? ahead : detents, start);
  }
  return nearest(detents, start - dy);
}
