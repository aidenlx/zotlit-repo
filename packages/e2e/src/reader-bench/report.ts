import type { Baseline, Floor } from "./baseline.ts";
import { BLIND_SHARE, floorsOf } from "./baseline.ts";
import { METRICS } from "./metrics.ts";
import type { DeviceVersion } from "./stage.ts";
import type { CellResult, JudgedCell, Row } from "./verdict.ts";
import { overall, show, showSamples } from "./verdict.ts";

export interface ReportHead {
  readonly device: string;
  readonly version: DeviceVersion;
  readonly base: string;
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
  ...rows.map(({ metric, base, new: fresh, stored, note }) => {
    const { label, unit, target } = METRICS[metric]!;
    const value = (each: number | undefined) =>
      each === undefined ? "-" : showEach(metric, each);
    return `| ${label} | ${showSamples(metric, base, unit)} | ${showSamples(metric, fresh, unit)} | ${value(stored?.budget)} | ${value(stored?.band)} | ${target ?? ""} | ${stored || note === "shown only" ? NOTES[note] : ""} |`;
  }),
];

function blindLine(floors: readonly Floor[]): string[] {
  const blind = floors.filter((floor) => floor.blind);
  if (blind.length === 0) return [];
  const each = blind.map(
    ({ metric, loss }) =>
      `${METRICS[metric]!.label} (fails from ${showEach(metric, loss)})`,
  );
  return [
    `**Blind on this device:** a loss of ${100 * BLIND_SHARE} % of the value can pass in ${each.join("; ")}.`,
    "",
  ];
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
      return [
        "",
        `## ${name}`,
        "",
        `Stored runs of ${cell.commit}: ${cell.runs.length}.`,
        "",
        "| Metric | Trunk | Smallest loss that fails | Share of the value | |",
        "|---|---|---|---|---|",
        ...floors.map(({ metric, value, loss, range, blind }) => {
          const share =
            METRICS[metric]!.event || value === 0
              ? "-"
              : `${Math.round((100 * loss) / value)} %`;
          return `| ${METRICS[metric]!.label} | ${showEach(metric, value)} | ${showEach(metric, loss)} (${range.map((end) => show(end)).join(" to ")}) | ${share} | ${blind ? "**blind**" : ""} |`;
        }),
      ];
    }),
    "",
  ].join("\n");

function conditions({ visits }: CellResult): string {
  const loads = visits.flatMap(({ load }) => load);
  const loops = visits.flatMap(({ loopMs }) => loopMs);
  const gestures = visits
    .map(({ gestures: all, lost }) => `${all - lost}/${all}`)
    .join(", ");
  return `Visits ${visits.map(({ side }) => side).join(", ")}; gestures that moved the page ${gestures}; load of the Mac ${show(Math.min(...loads))}-${show(Math.max(...loads))}; fixed CPU loop ${show(Math.min(...loops))}-${show(Math.max(...loops))} ms.`;
}

export function reportOf(
  { device, version, base, fresh, date, stored }: ReportHead,
  results: readonly CellResult[],
  judged: readonly JudgedCell[],
): string {
  return [
    `# Reader benchmark on ${device}: ${overall(judged)}`,
    "",
    `Trunk \`${base}\`, new \`${fresh}\`, ${date}. ${version.model}, system ${version.os}, WebView ${version.webView}.`,
    ...judged.flatMap(({ cell, verdict, reasons, rows }) => {
      const kept = stored?.cells[cell];
      return [
        "",
        `## ${cell}: ${verdict}`,
        "",
        ...reasons.map((reason) => `- ${reason}`),
        ...(reasons.length > 0 ? [""] : []),
        ...cellTable(rows),
        "",
        ...(kept ? blindLine(floorsOf(kept)) : []),
        conditions(results.find((result) => result.cell === cell)!),
      ];
    }),
    "",
  ].join("\n");
}
