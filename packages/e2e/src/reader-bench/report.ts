import { METRICS } from "./metrics.ts";
import type { DeviceVersion } from "./stage.ts";
import type { CellResult, JudgedCell, Row } from "./verdict.ts";
import { overall, show } from "./verdict.ts";

export interface ReportHead {
  readonly device: string;
  readonly version: DeviceVersion;
  readonly base: string;
  readonly fresh: string;
  readonly date: string;
}

const NOTES: Record<Row["note"], string> = {
  "": "same",
  better: "better",
  worse: "**worse**",
  "over budget": "**over budget**",
  "shown only": "shown only",
};

const cellTable = (rows: readonly Row[]): string[] => [
  "| Metric | Trunk | New | Budget | Band | Target | Result |",
  "|---|---|---|---|---|---|---|",
  ...rows.map(({ metric, base, new: fresh, stored, note }) => {
    const { label, unit, target } = METRICS[metric]!;
    const value = (each: number | null | undefined) =>
      each == null ? "-" : show(each, unit);
    return `| ${label} | ${value(base)} | ${value(fresh)} | ${value(stored?.budget)} | ${value(stored?.band)} | ${target ?? ""} | ${stored || note === "shown only" ? NOTES[note] : ""} |`;
  }),
];

function conditions({ visits }: CellResult): string {
  const loads = visits.flatMap(({ load }) => load);
  const loops = visits.flatMap(({ loopMs }) => loopMs);
  const gestures = visits
    .map(({ gestures: all, lost }) => `${all - lost}/${all}`)
    .join(", ");
  return `Visits ${visits.map(({ side }) => side).join(", ")}; gestures that moved the page ${gestures}; load of the Mac ${show(Math.min(...loads))}-${show(Math.max(...loads))}; fixed CPU loop ${show(Math.min(...loops))}-${show(Math.max(...loops))} ms.`;
}

export function reportOf(
  { device, version, base, fresh, date }: ReportHead,
  results: readonly CellResult[],
  judged: readonly JudgedCell[],
): string {
  return [
    `# Reader benchmark on ${device}: ${overall(judged)}`,
    "",
    `Trunk \`${base}\`, new \`${fresh}\`, ${date}. ${version.model}, system ${version.os}, WebView ${version.webView}.`,
    ...judged.flatMap(({ cell, verdict, reasons, rows }) => [
      "",
      `## ${cell}: ${verdict}`,
      "",
      ...reasons.map((reason) => `- ${reason}`),
      ...(reasons.length > 0 ? [""] : []),
      ...cellTable(rows),
      "",
      conditions(results.find((result) => result.cell === cell)!),
    ]),
    "",
  ].join("\n");
}
