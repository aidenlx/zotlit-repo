import type { Metric } from "./metrics.ts";
import { METRICS } from "./metrics.ts";
import type { Side } from "./plan.ts";
import { startsCool } from "./plan.ts";
import type { Samples } from "./recording.ts";
import { median } from "./recording.ts";

export interface Visit {
  readonly side: Side;
  readonly samples: Samples;
  readonly load: readonly [number, number];
  readonly loopMs: readonly [number, number];
  readonly lost: number;
  readonly gestures: number;
  readonly reloaded: boolean;
}

export interface CellResult {
  readonly cell: string;
  readonly visits: readonly Visit[];
}

/** What the stored runs of trunk say about a metric. */
export interface Bounds {
  readonly value: number;
  /** The noise between two visits of a build and two others: for "worse", and for the control. */
  readonly band: number;
  readonly budget: number;
  /** The budget is of another day, so its band holds the distance between runs too. */
  readonly budgetBand: number;
}

export type Verdict = "pass" | "fail" | "not usable" | "no baseline";

export interface Row {
  readonly metric: string;
  readonly base: readonly number[];
  readonly new: readonly number[];
  readonly stored: Bounds | undefined;
  readonly note: "" | "better" | "worse" | "over budget" | "shown only";
}

export interface JudgedCell {
  readonly cell: string;
  readonly verdict: Verdict;
  readonly reasons: readonly string[];
  readonly rows: readonly Row[];
}

/** An iPhone SE 2 with a clock up to 23 % slower draws the same frames in a pinch, and fewer in a scroll. */
const HEAT_LIMITS = { warm: 1.25, rested: 1.1 };
const LOST_LIMIT = 1 / 3;
/** The control compares one visit with one, "worse" two with two. */
const CONTROL_SHARE = Math.SQRT2;

export const samplesOf = (
  visits: readonly Pick<Visit, "side" | "samples">[],
  metric: string,
  side?: Side,
): number[] =>
  visits.flatMap((visit) =>
    side && visit.side !== side ? [] : (visit.samples[metric] ?? []),
  );

const sum = (values: readonly number[]) =>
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

const marginsOf = (
  metric: string,
  { base, new: fresh }: Record<Side, number>,
  { band, budget, budgetBand }: Bounds,
) => ({
  trunk: band - worseBy(METRICS[metric]!, fresh, base),
  budget: budgetBand - worseBy(METRICS[metric]!, fresh, budget),
});

/** What the new build can still lose before it fails. */
export function marginOf(
  metric: string,
  values: Record<Side, number>,
  bounds: Bounds,
): number {
  const { trunk, budget } = marginsOf(metric, values, bounds);
  return Math.min(trunk, budget);
}

const label = (metric: string) => METRICS[metric]!.label;
export const show = (value: number, unit = ""): string =>
  `${Math.abs(value) >= 100 ? Math.round(value) : Math.round(value * 10) / 10}${unit && ` ${unit}`}`;
export function showSamples(
  metric: string,
  samples: readonly number[],
  unit = "",
): string {
  const value = valueOf(metric, samples);
  if (value === null) return "-";
  return METRICS[metric]!.event
    ? `${sum(samples)} in ${samples.length}`
    : show(value, unit);
}

function unusable(
  { cell, visits }: CellResult,
  stored: Readonly<Record<string, Bounds>> | undefined,
): string[] {
  const bases = visits.filter(({ side }) => side === "base");
  // Heat slows both ends of a visit; one slow end is other work of the device.
  const loops = visits.map(({ loopMs }) => Math.min(...loopMs));
  const slow = Math.max(...loops) / Math.min(...loops);
  return [
    ...(bases.length < 2 || bases.length === visits.length
      ? ["the run ended before each side had its visits"]
      : []),
    ...(bases.some(({ reloaded }) => reloaded)
      ? ["the page reloaded in a visit of the base build"]
      : []),
    ...visits
      .filter(({ lost, gestures }) => lost > gestures * LOST_LIMIT)
      .map(
        ({ side, lost, gestures }) =>
          `${lost} of ${gestures} gestures did not reach the page of the ${side} build`,
      ),
    ...(slow > (startsCool(cell) ? HEAT_LIMITS.rested : HEAT_LIMITS.warm)
      ? [`the fixed CPU loop became ${show(100 * (slow - 1))} % slower: heat`]
      : []),
    ...Object.entries(stored ?? {}).flatMap(([metric, { band }]) => {
      if (bases.length < 2) return [];
      const [one, other] = [bases[0]!, bases.at(-1)!].map((visit) =>
        samplesOf([visit], metric),
      ) as [number[], number[]];
      const [first, last] = [valueOf(metric, one), valueOf(metric, other)];
      if (first === null || last === null) return [];
      const allowed = band * CONTROL_SHARE;
      return Math.abs(worseBy(METRICS[metric]!, first, last)) > allowed
        ? [
            `control: "${label(metric)}" of the same build is ${showSamples(metric, one)} and ${showSamples(metric, other)}, more apart than ${show(allowed)}`,
          ]
        : [];
    }),
  ];
}

export function judge(
  result: CellResult,
  stored: Readonly<Record<string, Bounds>> | undefined,
): JudgedCell {
  const { cell, visits } = result;
  const news = visits.filter(({ side }) => side === "new");
  const rows = Object.entries(METRICS).flatMap(([metric, spec]): Row[] => {
    const samples = {
      base: samplesOf(visits, metric, "base"),
      new: samplesOf(visits, metric, "new"),
    };
    if (samples.base.length === 0 && samples.new.length === 0) return [];
    const bounds = stored?.[metric];
    const row = { metric, ...samples, stored: bounds };
    if (spec.shownOnly) return [{ ...row, note: "shown only" }];
    const base = valueOf(metric, samples.base);
    const fresh = valueOf(metric, samples.new);
    if (!bounds || base === null || fresh === null)
      return [{ ...row, note: "" }];
    const margins = marginsOf(metric, { base, new: fresh }, bounds);
    if (margins.trunk < 0) return [{ ...row, note: "worse" }];
    if (margins.budget < 0) return [{ ...row, note: "over budget" }];
    const isBetter = worseBy(spec, base, fresh) > bounds.band;
    return [{ ...row, note: isBetter ? "better" : "" }];
  });
  const reasons = unusable(result, stored);
  if (reasons.length > 0) return { cell, verdict: "not usable", reasons, rows };
  if (news.some(({ reloaded }) => reloaded))
    return {
      cell,
      verdict: "fail",
      reasons: ["the page reloaded in a visit of the new build"],
      rows,
    };
  if (!stored)
    return {
      cell,
      verdict: "no baseline",
      reasons: ["no baseline of this device, system and WebView has this cell"],
      rows,
    };
  const failed = rows.flatMap(
    ({ metric, base, new: fresh, stored: kept, note }) =>
      note === "worse"
        ? [
            `"${label(metric)}" went from ${showSamples(metric, base)} to ${showSamples(metric, fresh)}`,
          ]
        : note === "over budget"
          ? [
              `"${label(metric)}" is ${showSamples(metric, fresh)}, its budget is ${show(kept!.budget)}`,
            ]
          : fresh.length === 0 && !METRICS[metric]!.shownOnly
            ? [`"${label(metric)}" has no value in the new build`]
            : [],
  );
  return {
    cell,
    verdict: failed.length > 0 ? "fail" : "pass",
    reasons: failed,
    rows,
  };
}

export const onBusyMac = (judged: JudgedCell): JudgedCell => ({
  ...judged,
  verdict: "not usable",
  reasons: ["--max-load let the run start on a busy Mac", ...judged.reasons],
});

export function overall(cells: readonly JudgedCell[]): Verdict {
  const verdicts = new Set(cells.map(({ verdict }) => verdict));
  return (
    (["fail", "not usable", "no baseline"] as const).find((verdict) =>
      verdicts.has(verdict),
    ) ?? "pass"
  );
}
