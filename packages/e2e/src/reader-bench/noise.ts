import type { Metric } from "./metrics.ts";
import { METRICS } from "./metrics.ts";
import type { Side } from "./plan.ts";
import type { Samples } from "./recording.ts";
import { median, percentile } from "./recording.ts";

export interface Bounds {
  readonly runs: number;
  readonly samples: readonly number[];
  readonly value: number;
  /** The noise between two visits of a build and two others: for "worse", and for the control. */
  readonly band: number;
  /** Of another day, so its band holds the distance between runs too. */
  readonly budget?: { readonly value: number; readonly band: number };
  /** The event is in no stored run, and there are enough of them to say so. */
  readonly never?: boolean;
}

export const ENOUGH_RUNS = 3;
/**
 * How much wider the band is with 0, 1 and 2 stored runs. Runs of one build, put together from the kept holds,
 * then fail in at most 2 % of the cases, as with 3 stored runs.
 */
const WIDER = [3, 2, 1.2];
const LEAST_SAMPLES = 4;
const RESAMPLES = 10_000;
const BAND_SHARE = 0.999;

export const samplesOf = (
  visits: readonly { readonly side: Side; readonly samples: Samples }[],
  metric: string,
  side?: Side,
): number[] =>
  visits.flatMap((visit) =>
    side && visit.side !== side ? [] : (visit.samples[metric] ?? []),
  );

export const sum = (values: readonly number[]): number =>
  values.reduce((total, value) => total + value, 0);

export function valueOf(
  metric: string,
  samples: readonly number[],
): number | null {
  if (samples.length === 0) return null;
  return METRICS[metric]!.event
    ? sum(samples) / samples.length
    : median(samples);
}

/** Rounded, because 4/5 - 3/5 is more than 1/5 in floating point. */
export const worseBy = (
  { better }: Pick<Metric, "better">,
  value: number,
  than: number,
): number =>
  Math.round((better === "lower" ? value - than : than - value) * 1e4) / 1e4;

function* randomNumbers(): Generator<number, never> {
  for (let state = 1; ;) {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    yield state / 2 ** 32;
  }
}

export function noiseBand(
  metric: string,
  samples: readonly number[],
  { size, wider = 1 }: { size: number; wider?: number },
): number {
  const random = randomNumbers();
  const draw = () =>
    valueOf(
      metric,
      Array.from(
        { length: size },
        () => samples[Math.floor(random.next().value * samples.length)]!,
      ),
    )!;
  const differences = Array.from({ length: RESAMPLES }, () =>
    Math.abs(draw() - draw()),
  );
  return Math.max(
    METRICS[metric]!.floor,
    Math.ceil(wider * percentile(differences, BAND_SHARE) * 100) / 100,
  );
}

export function boundsWith(
  metric: string,
  stored: Bounds | undefined,
  trunk: readonly number[],
): Bounds | undefined {
  const runs = stored?.runs ?? 0;
  const value = valueOf(metric, trunk);
  if (stored && runs >= ENOUGH_RUNS)
    return stored.never && value === 0 ? { ...stored, band: 0 } : stored;
  const samples = [...(stored?.samples ?? []), ...trunk];
  if (value === null || samples.length < LEAST_SAMPLES) return undefined;
  return {
    runs,
    samples,
    value: stored?.value ?? value,
    band: noiseBand(metric, samples, {
      size: trunk.length,
      wider: WIDER[runs]!,
    }),
  };
}

const marginsOf = (
  metric: string,
  { base, new: fresh }: Readonly<Record<Side, number>>,
  { band, budget }: Bounds,
) => ({
  trunk: band - worseBy(METRICS[metric]!, fresh, base),
  budget: budget
    ? budget.band - worseBy(METRICS[metric]!, fresh, budget.value)
    : Infinity,
});

export function failureOf(
  metric: string,
  values: Readonly<Record<Side, number>>,
  bounds: Bounds,
): "worse" | "over budget" | undefined {
  const margins = marginsOf(metric, values, bounds);
  if (margins.trunk < 0) return "worse";
  return margins.budget < 0 ? "over budget" : undefined;
}

export interface Limit {
  readonly loss: number;
  /** The smallest number of events in one run that fails. */
  readonly events?: number;
  readonly pinches: number;
}

export function limitOf(
  metric: string,
  samples: Readonly<Record<Side, readonly number[]>>,
  bounds: Bounds,
): Limit | undefined {
  const base = valueOf(metric, samples.base);
  const fresh = valueOf(metric, samples.new);
  if (base === null || fresh === null) return undefined;
  const { trunk, budget } = marginsOf(metric, { base, new: fresh }, bounds);
  const loss = Math.max(0, Math.min(trunk, budget));
  const pinches = samples.base.length;
  return {
    loss,
    pinches,
    ...(METRICS[metric]!.event && {
      events: Math.floor((fresh + loss) * pinches + 1e-6) + 1,
    }),
  };
}

export const BLIND_SHARE = 0.5;
export function isBlind(
  metric: string,
  value: number,
  { loss, events }: Limit,
): boolean {
  if (events !== undefined) return events > 1;
  const { floor } = METRICS[metric]!;
  return loss > (value < floor ? floor : BLIND_SHARE * value);
}
