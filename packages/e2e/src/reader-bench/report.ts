import type { Baseline, BuildId, StoredCell } from "./baseline.ts";
import { floorsOf, isSameReader } from "./baseline.ts";
import { METRICS } from "./metrics.ts";
import type { Limit } from "./noise.ts";
import {
  BLIND_SHARE,
  boundsWith,
  ENOUGH_RUNS,
  isBlind,
  limitOf,
  valueOf,
} from "./noise.ts";
import type { DeviceVersion } from "./stage.ts";
import type { CellResult, JudgedCell, Row } from "./verdict.ts";
import { heatOf, overall, show, showSamples, slowerBy } from "./verdict.ts";

export interface ReportHead {
  readonly device: string;
  readonly version: DeviceVersion;
  readonly base: BuildId;
  readonly fresh: string;
  readonly date: string;
  readonly stored: Baseline | undefined;
}

const NOTES: Record<Row["note"], string> = {
  "": "same",
  better: "better",
  worse: "**worse**",
  "over budget": "**over budget**",
  "shown only": "shown only",
};

const showEach = (metric: string, value: number): string =>
  METRICS[metric]!.event
    ? `${Math.round(value * 100) / 100} a pinch`
    : show(value, METRICS[metric]!.unit);

const cellTable = (rows: readonly Row[]): string[] => [
  "| Metric | Trunk | New | Budget | Band | Target | Result |",
  "|---|---|---|---|---|---|---|",
  ...rows.map(({ metric, base, new: fresh, bounds, note }) => {
    const { label, unit, target, hasTrialBand } = METRICS[metric]!;
    const band = (hasTrialBand ? boundsWith(metric, undefined, base) : bounds)
      ?.band;
    const result = hasTrialBand
      ? "not judged, band of this run alone"
      : NOTES[note];
    const value = (each: number | undefined) =>
      each === undefined ? "-" : showEach(metric, each);
    return `| ${label} | ${showSamples(metric, base, unit)} | ${showSamples(metric, fresh, unit)} | ${value(bounds?.budget?.value)} | ${value(band)} | ${target ?? ""} | ${bounds || note === "shown only" ? result : ""} |`;
  }),
];

const showLimit = (metric: string, { loss, events, pinches }: Limit) =>
  events === undefined ? showEach(metric, loss) : `${events} in ${pinches}`;

function blindLine(rows: readonly Row[]): string[] {
  const blind = rows.flatMap(({ metric, base, bounds }) => {
    const limit = bounds && limitOf(metric, { base, new: base }, bounds);
    return limit && isBlind(metric, valueOf(metric, base)!, limit)
      ? [`${METRICS[metric]!.label} (fails from ${showLimit(metric, limit)})`]
      : [];
  });
  if (blind.length === 0) return [];
  return [
    `**Blind in this run:** a loss of ${100 * BLIND_SHARE} % of the value, or a single event, can pass in ${blind.join("; ")}.`,
    "",
  ];
}

const runsOf = ({ commit, runs }: StoredCell) =>
  `${runs.length} stored ${runs.length === 1 ? "run" : "runs"} of ${commit}`;

export function budgetLine(
  kept: StoredCell | undefined,
  base: BuildId,
  travelPx?: number,
): string {
  if (!kept) return "Budget not judged: no stored run.";
  if (travelPx !== undefined && kept.travelPx !== travelPx) {
    const previous =
      kept.travelPx == null ? "was not recorded" : `was ${kept.travelPx} px`;
    return `Budget not judged: stored stroke travel ${previous}. This run uses ${travelPx} px. Store a new baseline.`;
  }
  if (!isSameReader(kept, base))
    return `Budget not judged: the baseline is of ${kept.commit}, the reader changed since: store a new one (${runsOf(kept)}).`;
  if (kept.runs.length < ENOUGH_RUNS)
    return `Budget not judged: ${runsOf(kept)}, it takes ${ENOUGH_RUNS}.`;
  return `Budget from ${runsOf(kept)}.`;
}

export const floorReport = ({
  device,
  model,
  os,
  webView,
  cells,
}: Baseline): string =>
  [
    `# Smallest loss that fails on ${device}`,
    "",
    `${model}, system ${os}, WebView ${webView}. Each stored run compared trunk with itself; the loss is what its second side could still lose, as median (range).`,
    ...Object.entries(cells).flatMap(([name, cell]) => {
      const floors = floorsOf(cell);
      if (floors.length === 0) return [];
      const isKnown = cell.runs.length >= ENOUGH_RUNS;
      return [
        "",
        `## ${name}`,
        "",
        `${runsOf(cell)}${isKnown ? "" : `; a floor and a budget take ${ENOUGH_RUNS}`}.`,
        "",
        "| Metric | Trunk | Stored runs | Smallest loss that fails | Share of the value | |",
        "|---|---|---|---|---|---|",
        ...floors.map(({ metric, value, loss, range, blind, events }) => {
          const row = `| ${METRICS[metric]!.label} | ${showEach(metric, value)} | ${cell.runs.length} |`;
          if (!isKnown) return `${row} not known | - | |`;
          const fails = events
            ? `${events.fail} in ${events.of}`
            : `${showEach(metric, loss)} (${range.map((end) => show(end)).join(" to ")})`;
          const share =
            METRICS[metric]!.event || value === 0
              ? "-"
              : `${Math.round((100 * loss) / value)} %`;
          return `${row} ${fails} | ${share} | ${blind ? "**blind**" : ""} |`;
        }),
      ];
    }),
    "",
  ].join("\n");

const showRange = (values: readonly number[]) =>
  [
    ...new Set(
      [Math.min(...values), Math.max(...values)].map((each) => show(each)),
    ),
  ].join("-");

function conditions(result: CellResult): string {
  const { visits } = result;
  const { isHot, slowdown, limit } = heatOf(result);
  const loads = visits.flatMap(({ load }) => load);
  const loops = visits.flatMap(({ loopMs }) => loopMs);
  const starts = visits.flatMap(({ side, startLoopMs }) =>
    startLoopMs.length > 0 ? [`${side} ${showRange(startLoopMs)}`] : [],
  );
  const gestures = visits
    .map(({ gestures: all, lost }) => `${all - lost}/${all}`)
    .join(", ");
  return `Visits ${visits.map(({ side }) => side).join(", ")}; gestures that moved the page ${gestures}; load of the Mac ${showRange(loads)}; fixed CPU loop ${showRange(loops)} ms before and after a visit${starts.length > 0 ? `; at the start of a run ${starts.join(", ")} ms` : ""}; heat: ${isHot ? "yes" : "none"}, the slowest is ${slowerBy(slowdown)} than the fastest, and the limit is ${slowerBy(limit)}.`;
}

export function reportOf(
  { device, version, base, fresh, date, stored }: ReportHead,
  results: readonly CellResult[],
  judged: readonly JudgedCell[],
): string {
  return [
    `# Reader benchmark on ${device}: ${overall(judged)}`,
    "",
    `Trunk \`${base.commit}\`, new \`${fresh}\`, ${date}. ${version.model}, system ${version.os}, WebView ${version.webView}.`,
    ...judged.flatMap(({ cell, verdict, reasons, rows }) => {
      const result = results.find((each) => each.cell === cell)!;
      return [
        "",
        `## ${cell}: ${verdict}`,
        "",
        ...reasons.map((reason) => `- ${reason}`),
        ...(reasons.length > 0 ? [""] : []),
        ...cellTable(rows),
        "",
        budgetLine(stored?.cells[cell], base, result.travelPx),
        "",
        ...blindLine(rows),
        conditions(result),
      ];
    }),
    "",
  ].join("\n");
}
