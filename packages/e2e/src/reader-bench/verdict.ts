import type { Metric } from "./metrics.ts";
import { METRICS } from "./metrics.ts";
import type { Samples } from "./recording.ts";
import { median, percentile } from "./recording.ts";

export type Side = "base" | "new";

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

export interface StoredMetric {
  readonly value: number;
  readonly band: number;
  readonly budget: number;
}

export type StoredCell = Record<string, StoredMetric>;

export interface StoredRun {
  readonly measured: string;
  readonly commit: string;
  readonly metrics: StoredCell;
}

export interface Baseline {
  readonly device: string;
  readonly model: string;
  readonly os: string;
  readonly webView: string;
  readonly cells: Record<string, StoredRun>;
}

export type Verdict = "pass" | "fail" | "not usable" | "no baseline";

export interface Row {
  readonly metric: string;
  readonly base: number | null;
  readonly new: number | null;
  readonly stored: StoredMetric | undefined;
  readonly note: "" | "better" | "worse" | "over budget" | "shown only";
}

export interface JudgedCell {
  readonly cell: string;
  readonly verdict: Verdict;
  readonly reasons: readonly string[];
  readonly rows: readonly Row[];
}

const RESAMPLES = 10_000;
const BAND_SHARE = 0.999;
/** An iPhone SE 2 changes its clock in steps up to 23 % slower, and its frames stay the same. */
const HEAT_LIMIT = 1.25;
const LOST_LIMIT = 1 / 3;

function* randomNumbers(): Generator<number, never> {
  for (let state = 1; ;) {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    yield state / 2 ** 32;
  }
}

export function noiseBand(
  samples: readonly number[],
  visitSize: number,
  floor: number,
): number {
  const random = randomNumbers();
  const draw = () =>
    median(
      Array.from(
        { length: visitSize },
        () => samples[Math.floor(random.next().value * samples.length)]!,
      ),
    );
  const differences = Array.from({ length: RESAMPLES }, () =>
    Math.abs(draw() - draw()),
  );
  return Math.max(floor, percentile(differences, BAND_SHARE));
}

const valuesOf = (visits: readonly Visit[], metric: string) =>
  visits.flatMap((visit) => visit.samples[metric] ?? []);
const middle = (values: readonly number[]) =>
  values.length === 0 ? null : median(values);
const worseBy = ({ better }: Metric, value: number, than: number) =>
  better === "lower" ? value - than : than - value;

const label = (metric: string) => METRICS[metric]!.label;
export const show = (value: number, unit = ""): string =>
  `${Math.abs(value) >= 100 ? Math.round(value) : Math.round(value * 10) / 10}${unit && ` ${unit}`}`;

function unusable(
  { visits }: CellResult,
  stored: StoredCell | undefined,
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
    ...(slow > HEAT_LIMIT
      ? [`the fixed CPU loop became ${show(100 * (slow - 1))} % slower: heat`]
      : []),
    ...Object.entries(stored ?? {}).flatMap(([metric, { band }]) => {
      if (!METRICS[metric] || METRICS[metric].shownOnly || bases.length < 2)
        return [];
      const [first, last] = [bases[0]!, bases.at(-1)!].map((visit) =>
        middle(valuesOf([visit], metric)),
      );
      if (first == null || last == null) return [];
      const difference = Math.abs(first - last);
      return difference > band
        ? [
            `control: "${label(metric)}" of the same build is ${show(first)} and ${show(last)}, more apart than the band of ${show(band)}`,
          ]
        : [];
    }),
  ];
}

export function judge(
  result: CellResult,
  stored: StoredCell | undefined,
): JudgedCell {
  const { cell, visits } = result;
  const bases = visits.filter(({ side }) => side === "base");
  const news = visits.filter(({ side }) => side === "new");
  const rows = Object.entries(METRICS).flatMap(([metric, spec]): Row[] => {
    const base = middle(valuesOf(bases, metric));
    const fresh = middle(valuesOf(news, metric));
    if (base === null && fresh === null) return [];
    const kept = stored?.[metric];
    const row = { metric, base, new: fresh, stored: kept };
    if (spec.shownOnly) return [{ ...row, note: "shown only" }];
    if (!kept || base === null || fresh === null) return [{ ...row, note: "" }];
    const change = worseBy(spec, fresh, base);
    if (change > kept.band) return [{ ...row, note: "worse" }];
    if (worseBy(spec, fresh, kept.budget) > kept.band)
      return [{ ...row, note: "over budget" }];
    return [{ ...row, note: change < -kept.band ? "better" : "" }];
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
        ? [`"${label(metric)}" went from ${show(base!)} to ${show(fresh!)}`]
        : note === "over budget"
          ? [
              `"${label(metric)}" is ${show(fresh!)}, its budget is ${show(kept!.budget)}`,
            ]
          : fresh === null && !METRICS[metric]!.shownOnly && base !== null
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

export function storeCell(
  { visits }: CellResult,
  commit: string,
  before?: StoredRun,
): StoredCell {
  return Object.fromEntries(
    Object.entries(METRICS).flatMap(([metric, spec]) => {
      const samples = valuesOf(visits, metric);
      if (samples.length === 0) return [];
      const value = round(median(samples));
      const visitSize = Math.max(1, Math.round(samples.length / visits.length));
      const old = before?.metrics[metric];
      const budget =
        old && worseBy(spec, value, old.budget) > 0 ? old.budget : value;
      // The first run of a build gives the noise in a hold. Each later one adds the distance between holds.
      const sameBuild = old && before?.commit === commit ? old : undefined;
      const seen = [
        ...visits.map((visit) => middle(visit.samples[metric] ?? [])),
        sameBuild?.value ?? null,
      ].filter((each) => each !== null);
      const band = Math.max(
        sameBuild?.band ?? noiseBand(samples, visitSize, spec.floor),
        Math.max(...seen) - Math.min(...seen),
      );
      return [[metric, { value, band: Math.ceil(band * 100) / 100, budget }]];
    }),
  );
}

const round = (value: number) => Math.round(value * 100) / 100;

export const sameDevice = (
  a: Pick<Baseline, "device" | "model" | "os" | "webView">,
  b: Pick<Baseline, "device" | "model" | "os" | "webView">,
): boolean =>
  a.device === b.device &&
  a.model === b.model &&
  a.os === b.os &&
  a.webView === b.webView;

export function overall(cells: readonly JudgedCell[]): Verdict {
  const verdicts = new Set(cells.map(({ verdict }) => verdict));
  return (
    (["fail", "not usable", "no baseline"] as const).find((verdict) =>
      verdicts.has(verdict),
    ) ?? "pass"
  );
}
