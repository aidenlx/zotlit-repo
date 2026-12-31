export type Detent = "closed" | "half" | "full";

/** The strip that the finger pulls needs `data-ignore-swipe="true"`, or Obsidian takes the touch for its own swipes. An empty value keeps no touch. */
export type SheetDetents = readonly [Detent, ...Detent[]];

export type SheetHeights = Readonly<Record<Exclude<Detent, "closed">, number>>;

const heightIn = (heights: SheetHeights) => (detent: Detent) =>
  detent === "closed" ? 0 : heights[detent];

export interface DragSample {
  readonly atMs: number;
  readonly dy: number;
}

export type DragSamples = [DragSample, ...DragSample[]];

const FLICK_PX_PER_MS = 0.5;
const VELOCITY_WINDOW_MS = 100;

export function releaseVelocity(
  samples: Readonly<DragSamples>,
  release: DragSample,
): number {
  const windowStart = release.atMs - VELOCITY_WINDOW_MS;
  const start =
    samples.findLast(({ atMs }) => atMs <= windowStart) ?? samples[0];
  return (
    (release.dy - start.dy) / (release.atMs - Math.max(start.atMs, windowStart))
  );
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
  const heightOf = heightIn(heights);
  const nearest = (reach: readonly Detent[], height: number) =>
    reach.reduce((best, detent) =>
      Math.abs(heightOf(detent) - height) < Math.abs(heightOf(best) - height)
        ? detent
        : best,
    );
  const released = heightOf(from) - dy;
  if (Math.abs(velocity) > FLICK_PX_PER_MS) {
    const ahead = detents.filter((detent) =>
      velocity > 0 ? heightOf(detent) < released : heightOf(detent) > released,
    );
    return nearest(ahead.length > 0 ? ahead : detents, released);
  }
  return nearest(detents, released);
}

export function dragOffset({
  detents,
  heights,
  from,
  dy,
}: {
  readonly detents: SheetDetents;
  readonly heights: SheetHeights;
  readonly from: Detent;
  readonly dy: number;
}): number {
  const heightOf = heightIn(heights);
  return Math.max(dy, heightOf(from) - Math.max(...detents.map(heightOf)));
}
