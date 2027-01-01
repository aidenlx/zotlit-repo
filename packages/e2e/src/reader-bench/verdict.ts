import { METRICS } from "./metrics.ts";
import type { Bounds } from "./noise.ts";
import {
  boundsWith,
  failureOf,
  samplesOf,
  sum,
  valueOf,
  worseBy,
} from "./noise.ts";
import type { Side } from "./plan.ts";
import { startsCool, VISITS_OF_A_BUILD } from "./plan.ts";
import type { Samples } from "./recording.ts";

import { BUSY_LOAD_LIMIT } from "#startup-record.ts";

export interface Visit {
  readonly side: Side;
  readonly samples: Samples;
  readonly load: readonly [number, number];
  /** The fixed CPU loop right before and right after the visit. */
  readonly loopMs: readonly [number, number];
  /** The fixed CPU loop at the start of each run, in a cell that starts cool. */
  readonly startMs: readonly number[];
  readonly lost: number;
  readonly gestures: number;
  readonly reloaded: boolean;
}

export interface CellResult {
  readonly cell: string;
  readonly visits: readonly Visit[];
}

export type Verdict = "pass" | "fail" | "not usable" | "no baseline";

export interface Row {
  readonly metric: string;
  readonly base: readonly number[];
  readonly new: readonly number[];
  readonly bounds: Bounds | undefined;
  readonly note: "" | "better" | "worse" | "over budget" | "shown only";
}

export interface JudgedCell {
  readonly cell: string;
  readonly verdict: Verdict;
  readonly reasons: readonly string[];
  readonly rows: readonly Row[];
}

/** An iPhone SE 2 with a clock up to 23 % slower draws the same frames in a pinch, and fewer in a scroll. */
export const HEAT_LIMITS = { warm: 1.25, rested: 1.1 };
const LOST_LIMIT = 1 / 3;
/** The control compares one visit with one, "worse" two with two. */
const CONTROL_SHARE = Math.sqrt(VISITS_OF_A_BUILD);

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

/** How many times slower than its fastest the device was, and the most that the cell allows. */
export function heatOf({ cell, visits }: CellResult): {
  readonly slow: number;
  readonly limit: number;
} {
  const isRested = startsCool(cell);
  // Heat slows both ends of a visit; one slow end is other work of the device.
  const loops = visits.map(({ loopMs }) => Math.min(...loopMs));
  // The work of the page slows both ends of a scroll too, and the rest before each run ends that.
  const clocks = isRested ? visits.flatMap(({ startMs }) => startMs) : loops;
  const fastest = Math.min(...loops, ...clocks);
  return {
    slow: Math.max(fastest, ...clocks) / fastest,
    limit: isRested ? HEAT_LIMITS.rested : HEAT_LIMITS.warm,
  };
}

export function brokenBy(result: CellResult): string[] {
  const { cell, visits } = result;
  const bases = visits.filter(({ side }) => side === "base");
  const { slow, limit } = heatOf(result);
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
    ...(slow > limit
      ? [
          `the fixed CPU loop ${startsCool(cell) ? "at the start of a run was" : "became"} ${show(100 * (slow - 1))} % slower: heat`,
        ]
      : []),
  ];
}

function driftsOf({ visits }: CellResult, rows: readonly Row[]): string[] {
  const bases = visits.filter(({ side }) => side === "base");
  if (bases.length < 2) return [];
  return rows.flatMap(({ metric, bounds }) => {
    if (!bounds) return [];
    const [one, other] = [bases[0]!, bases.at(-1)!].map((visit) =>
      samplesOf([visit], metric),
    ) as [number[], number[]];
    const [first, last] = [valueOf(metric, one), valueOf(metric, other)];
    if (first === null || last === null) return [];
    const allowed = bounds.band * CONTROL_SHARE;
    return Math.abs(worseBy(METRICS[metric]!, first, last)) > allowed
      ? [
          `control: "${label(metric)}" of the same build is ${showSamples(metric, one)} and ${showSamples(metric, other)}, more apart than ${show(allowed)}`,
        ]
      : [];
  });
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
    if (spec.shownOnly)
      return [{ metric, ...samples, bounds: undefined, note: "shown only" }];
    const bounds = boundsWith(metric, stored?.[metric], samples.base);
    const row = { metric, ...samples, bounds };
    const base = valueOf(metric, samples.base);
    const fresh = valueOf(metric, samples.new);
    if (!bounds || base === null || fresh === null)
      return [{ ...row, note: "" }];
    const isBetter = worseBy(spec, base, fresh) > bounds.band;
    const failure = failureOf(metric, { base, new: fresh }, bounds);
    return [{ ...row, note: failure ?? (isBetter ? "better" : "") }];
  });
  const reasons = [...brokenBy(result), ...driftsOf(result, rows)];
  if (reasons.length > 0) return { cell, verdict: "not usable", reasons, rows };
  if (news.some(({ reloaded }) => reloaded))
    return {
      cell,
      verdict: "fail",
      reasons: ["the page reloaded in a visit of the new build"],
      rows,
    };
  const judged = rows.filter(({ note }) => note !== "shown only");
  if (judged.length > 0 && judged.every(({ bounds }) => !bounds))
    return {
      cell,
      verdict: "no baseline",
      reasons: ["this run alone has too few values to tell a loss from noise"],
      rows,
    };
  const failed = rows.flatMap(({ metric, base, new: fresh, bounds, note }) =>
    note === "worse"
      ? [
          `"${label(metric)}" went from ${showSamples(metric, base)} to ${showSamples(metric, fresh)}`,
        ]
      : note === "over budget"
        ? [
            `"${label(metric)}" is ${showSamples(metric, fresh)}, its budget is ${show(bounds!.budget!.value)}`,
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
  reasons: [
    `--max-load is above ${BUSY_LOAD_LIMIT}, so the times of this desktop run can include the other work of this Mac`,
    ...judged.reasons,
  ],
});

export function overall(cells: readonly JudgedCell[]): Verdict {
  const verdicts = new Set(cells.map(({ verdict }) => verdict));
  return (
    (["fail", "not usable", "no baseline"] as const).find((verdict) =>
      verdicts.has(verdict),
    ) ?? "pass"
  );
}
