import { METRICS } from "./metrics.ts";
import type { Bounds } from "./noise.ts";
import {
  boundsWith,
  ENOUGH_RUNS,
  isBlind,
  limitOf,
  noiseBand,
  samplesOf,
  valueOf,
  worseBy,
} from "./noise.ts";
import { VISITS_OF_A_BUILD } from "./plan.ts";
import { median } from "./recording.ts";
import type { Visit } from "./verdict.ts";

export interface StoredRun {
  readonly measured: string;
  readonly visits: readonly Pick<Visit, "side" | "samples">[];
}

export interface BuildId {
  readonly commit: string;
  readonly digest: string;
}

export interface StoredCell extends BuildId {
  readonly travelPx?: number | null;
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
  readonly events?: { readonly fail: number; readonly of: number };
}

/** With fewer runs, a rare page draw of trunk is often in none of them. */
export const RUNS_OF_NEVER = 7;

const judgedMetrics = Object.entries(METRICS).filter(
  ([, { shownOnly }]) => !shownOnly,
);

export const isSameReader = (one: BuildId, other: BuildId): boolean =>
  one.digest === other.digest;

export function boundsOf(
  cell: StoredCell,
  current: BuildId & { travelPx?: number | null | undefined } = cell,
): Record<string, Bounds> {
  const { budgets, runs } = cell;
  const isCurrent =
    isSameReader(cell, current) && cell.travelPx === current.travelPx;
  const visits = runs.flatMap((run) => run.visits);
  return Object.fromEntries(
    judgedMetrics.flatMap(([metric, spec]) => {
      const samples = samplesOf(visits, metric);
      const value = valueOf(metric, samples);
      if (value === null) return [];
      const visitSize =
        samples.length / visits.filter((visit) => visit.samples[metric]).length;
      const band = noiseBand(metric, samples, {
        size: Math.round(VISITS_OF_A_BUILD * visitSize),
      });
      const seen = runs.flatMap(
        (run) => valueOf(metric, samplesOf(run.visits, metric)) ?? [],
      );
      const earlier = budgets[metric];
      const bounds: Bounds = {
        runs: runs.length,
        samples,
        value,
        band,
        ...(isCurrent &&
          runs.length >= ENOUGH_RUNS && {
            budget: {
              value:
                earlier !== undefined && worseBy(spec, value, earlier) > 0
                  ? earlier
                  : value,
              band: band + Math.max(...seen) - Math.min(...seen),
            },
          }),
        never: spec.event && value === 0 && runs.length >= RUNS_OF_NEVER,
      };
      return [[metric, bounds]];
    }),
  );
}

export function floorsOf(cell: StoredCell): Floor[] {
  return Object.entries(boundsOf(cell)).flatMap(([metric, stored]) => {
    const limits = cell.runs.flatMap(({ visits }) => {
      const samples = {
        base: samplesOf(visits, metric, "base"),
        new: samplesOf(visits, metric, "new"),
      };
      const bounds = boundsWith(metric, stored, samples.base);
      return (bounds && limitOf(metric, samples, bounds)) ?? [];
    });
    if (limits.length === 0) return [];
    const losses = limits.map(({ loss }) => loss);
    const events = limits.flatMap(({ events: each }) => each ?? []);
    const { pinches } = limits.at(-1)!;
    const limit = {
      loss: median(losses),
      pinches,
      ...(events.length > 0 && { events: Math.ceil(median(events)) }),
    };
    return [
      {
        metric,
        value: stored.value,
        loss: limit.loss,
        range: [Math.min(...losses), Math.max(...losses)],
        blind: isBlind(metric, stored.value, limit),
        ...(limit.events !== undefined && {
          events: { fail: limit.events, of: pinches },
        }),
      },
    ];
  });
}

const rounded = (value: number) => Math.round(value * 100) / 100;

export function addRun(
  stored: StoredCell | undefined,
  { commit, digest }: BuildId,
  { measured, visits, travelPx }: StoredRun & { travelPx?: number | undefined },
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
  const before = stored?.travelPx === travelPx ? stored : undefined;
  if (before && isSameReader(before, { commit, digest }))
    return { ...before, runs: [...before.runs, run] };
  const budgets = { ...before?.budgets };
  if (before)
    for (const [metric, { budget }] of Object.entries(boundsOf(before)))
      if (budget) budgets[metric] = budget.value;
  return {
    commit,
    digest,
    ...(travelPx !== undefined && { travelPx }),
    budgets,
    runs: [run],
  };
}

export const sameDevice = (
  a: Pick<Baseline, "device" | "model" | "os" | "webView">,
  b: Pick<Baseline, "device" | "model" | "os" | "webView">,
): boolean =>
  a.device === b.device &&
  a.model === b.model &&
  a.os === b.os &&
  a.webView === b.webView;
