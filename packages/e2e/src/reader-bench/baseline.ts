import type { Metric } from "./metrics.ts";
import { METRICS } from "./metrics.ts";
import type { Side } from "./plan.ts";
import { median, percentile } from "./recording.ts";
import type { Bounds, Visit } from "./verdict.ts";
import { marginOf, samplesOf, valueOf, worseBy } from "./verdict.ts";

/** One build on both sides. */
export interface StoredRun {
  readonly measured: string;
  readonly visits: readonly Pick<Visit, "side" | "samples">[];
}

export interface StoredCell {
  readonly commit: string;
  /** The budgets that earlier commits left. */
  readonly budgets: Readonly<Record<string, number>>;
  readonly runs: readonly StoredRun[];
}

export interface Baseline {
  readonly device: string;
  readonly model: string;
  readonly os: string;
  readonly webView: string;
  /** The fixed CPU loop on the cool device. */
  readonly loopMs: number;
  readonly cells: Readonly<Record<string, StoredCell>>;
}

export interface Floor {
  readonly metric: string;
  readonly value: number;
  readonly loss: number;
  readonly range: readonly [number, number];
  readonly blind: boolean;
}

const RESAMPLES = 10_000;
const BAND_SHARE = 0.999;
/** A run visits each build two times. */
const SIDE_VISITS = 2;
/** A metric is blind when it takes a loss of more than this share of its value to fail a build. */
export const BLIND_SHARE = 0.5;

function* randomNumbers(): Generator<number, never> {
  for (let state = 1; ;) {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    yield state / 2 ** 32;
  }
}

/** Two sets of `size` samples of one build differ by less than this. */
export function noiseBand(
  metric: string,
  samples: readonly number[],
  size: number,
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
    Math.ceil(percentile(differences, BAND_SHARE) * 100) / 100,
  );
}

const judgedMetrics = Object.entries(METRICS).filter(
  ([, { shownOnly }]) => !shownOnly,
);

export function boundsOf({
  budgets,
  runs,
}: StoredCell): Record<string, Bounds> {
  const visits = runs.flatMap((run) => run.visits);
  return Object.fromEntries(
    judgedMetrics.flatMap(([metric, spec]) => {
      const samples = samplesOf(visits, metric);
      const value = valueOf(metric, samples);
      if (value === null) return [];
      const visitSize =
        samples.length / visits.filter((visit) => visit.samples[metric]).length;
      const band = noiseBand(
        metric,
        samples,
        Math.round(SIDE_VISITS * visitSize),
      );
      const seen = runs.flatMap(
        (run) => valueOf(metric, samplesOf(run.visits, metric)) ?? [],
      );
      const earlier = budgets[metric];
      const bounds: Bounds = {
        value,
        band,
        budget:
          earlier !== undefined && worseBy(spec, value, earlier) > 0
            ? earlier
            : value,
        budgetBand: band + Math.max(...seen) - Math.min(...seen),
      };
      return [[metric, bounds]];
    }),
  );
}

function isBlind(spec: Metric, value: number, loss: number): boolean {
  if (spec.event) return loss > BLIND_SHARE;
  return loss > (value < spec.floor ? spec.floor : BLIND_SHARE * value);
}

/** The smallest loss that fails a new build, from each stored run of trunk against itself. */
export function floorsOf(cell: StoredCell): Floor[] {
  return Object.entries(boundsOf(cell)).flatMap(([metric, bounds]) => {
    const losses = cell.runs.flatMap(({ visits }) => {
      const of = (side: Side) =>
        valueOf(metric, samplesOf(visits, metric, side));
      const [base, fresh] = [of("base"), of("new")];
      return base === null || fresh === null
        ? []
        : Math.max(0, marginOf(metric, { base, new: fresh }, bounds));
    });
    if (losses.length === 0) return [];
    const loss = median(losses);
    return [
      {
        metric,
        value: bounds.value,
        loss,
        range: [Math.min(...losses), Math.max(...losses)],
        blind: isBlind(METRICS[metric]!, bounds.value, loss),
      },
    ];
  });
}

const rounded = (value: number) => Math.round(value * 100) / 100;

export function addRun(
  before: StoredCell | undefined,
  commit: string,
  { measured, visits }: StoredRun,
): StoredCell {
  const run: StoredRun = {
    measured,
    visits: visits.map(({ side, samples }) => ({
      side,
      samples: Object.fromEntries(
        judgedMetrics.flatMap(([metric]) => {
          const values = samples[metric];
          return values ? [[metric, values.map(rounded)]] : [];
        }),
      ),
    })),
  };
  if (before?.commit === commit)
    return { ...before, runs: [...before.runs, run] };
  const budgets: Record<string, number> = {};
  if (before)
    for (const [metric, { budget }] of Object.entries(boundsOf(before)))
      budgets[metric] = budget;
  return { commit, budgets, runs: [run] };
}

export const sameDevice = (
  a: Pick<Baseline, "device" | "model" | "os" | "webView">,
  b: Pick<Baseline, "device" | "model" | "os" | "webView">,
): boolean =>
  a.device === b.device &&
  a.model === b.model &&
  a.os === b.os &&
  a.webView === b.webView;
