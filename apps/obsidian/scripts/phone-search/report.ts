import type { AnswerComparison } from "../__fixtures__/search-pass/host.ts";
import type { PassResult } from "../__fixtures__/search-pass/pass.ts";

export interface FootprintSample {
  readonly at: number;
  readonly pid: number;
  readonly bytes: number;
}

export interface PhaseMark {
  readonly phase: string;
  readonly at: number;
}

const MiB = 1024 * 1024;

export function parseSysmon(text: string): FootprintSample[] {
  return text.split("\n").flatMap((line) => {
    const space = line.indexOf(" ");
    if (space < 0 || !line.includes("com.apple.WebKit.WebContent")) return [];
    try {
      const sample = JSON.parse(line.slice(space + 1)) as {
        readonly pid?: number;
        readonly physFootprint?: number;
      };
      return typeof sample.pid === "number" &&
        typeof sample.physFootprint === "number"
        ? [
            {
              at: Number(line.slice(0, space)) * 1000,
              pid: sample.pid,
              bytes: sample.physFootprint,
            },
          ]
        : [];
    } catch {
      return [];
    }
  });
}

export function monitorSampled(text: string): boolean {
  const seconds = text.split("\n").flatMap((line) => {
    const space = line.indexOf(" ");
    if (space < 0) return [];
    try {
      const sample = JSON.parse(line.slice(space + 1)) as {
        readonly pid?: unknown;
      };
      return typeof sample.pid === "number" ? [line.slice(0, space)] : [];
    } catch {
      return [];
    }
  });
  return new Set(seconds).size > 1;
}

export function footprintOf(
  samples: readonly FootprintSample[],
  marks: readonly PhaseMark[],
  launchedAt = 0,
): {
  readonly pid: number | null;
  readonly peakMiB: number | null;
  readonly byPhase: Record<string, number | null>;
} {
  const before = new Set(
    samples.filter(({ at }) => at < launchedAt).map(({ pid }) => pid),
  );
  const started = [
    ...new Set(samples.map(({ pid }) => pid).filter((pid) => !before.has(pid))),
  ];
  const pid = started.length === 1 ? started[0]! : null;
  const own = samples.filter((sample) => sample.pid === pid);
  const peak = (inside: readonly FootprintSample[]) =>
    inside.length > 0
      ? Math.round(Math.max(...inside.map(({ bytes }) => bytes)) / MiB)
      : null;
  const phases = [...new Set(marks.map(({ phase }) => phase.split(":")[0]!))];
  return {
    pid,
    peakMiB: peak(own),
    byPhase: Object.fromEntries(
      phases.map((phase) => {
        const start = marks.find((m) => m.phase === `${phase}:start`)?.at;
        const end = marks.find((m) => m.phase === `${phase}:end`)?.at;
        return [
          phase,
          start === undefined || end === undefined
            ? null
            : peak(
                own.filter(({ at }) => at >= start - 1000 && at <= end + 1000),
              ),
        ];
      }),
    ),
  };
}

export function problemsOf(
  device: PassResult | null,
  comparison: AnswerComparison | null,
  budgetMiB: number,
): string[] {
  if (!device || !comparison) return ["the phone returned no result"];
  const heap = Math.max(0, ...Object.values(device.summary.heapPeakMiB));
  const { update, revisedHits, firstBuildDone } = device.summary;
  const revised = Math.min(update, 50);
  return [
    ...(comparison.empty ? ["the Mac found no paper for any query"] : []),
    ...(heap > budgetMiB
      ? [
          `the SQLite heap peaked at ${heap} MiB, above the budget of ${budgetMiB} MiB`,
        ]
      : []),
    ...(comparison.extra > 0
      ? [`the phone answered ${comparison.extra} queries more than were asked`]
      : []),
    ...(device.summary.failure
      ? [`the pass failed on the phone: ${device.summary.failure}`]
      : []),
    ...(comparison.missing > 0
      ? [`${comparison.missing} queries have no answer from the phone`]
      : []),
    ...(comparison.differ > 0
      ? [`${comparison.differ} queries differ from the Mac`]
      : []),
    ...(update > 0 && revisedHits !== revised
      ? [
          `the search found ${revisedHits} revised papers after the update of ${update} papers, not ${revised}: the search index is stale`,
        ]
      : []),
    ...(firstBuildDone === null || firstBuildDone === 0
      ? ["the first build of the search index showed no count of items done"]
      : []),
  ];
}

export interface PhoneReport {
  readonly size: number;
  readonly device: PassResult["summary"] | null;
  readonly mac: PassResult["summary"];
  readonly comparison: AnswerComparison | null;
  readonly footprint: ReturnType<typeof footprintOf>;
  readonly problems: readonly string[];
}

export function markdownOf(reports: readonly PhoneReport[]): string {
  const phases = [
    "syncWithoutIndex",
    "firstAnswer",
    "queries",
    "update",
    "syncWithIndex",
  ];
  const row = (cells: readonly unknown[]) =>
    `| ${cells.map(String).join(" | ")} |`;
  return [
    row([
      "Items",
      "Same as the Mac",
      "Queries",
      "p50 / p95 ms",
      "Mac p50 / p95 ms",
      "WebContent peak MiB",
      "SQLite heap peak MiB",
      ...phases.map((phase) => `${phase} ms (MiB)`),
    ]),
    row(Array.from({ length: 7 + phases.length }, () => "---")),
    ...reports.map((report) =>
      row([
        report.size,
        report.problems.length > 0
          ? report.problems.join("; ")
          : report.device
            ? "yes"
            : "no phone run",
        report.comparison?.queries ?? report.mac.queries,
        report.device ? `${report.device.p50} / ${report.device.p95}` : "-",
        `${report.mac.p50} / ${report.mac.p95}`,
        report.footprint.peakMiB ?? "-",
        report.device
          ? Math.max(...Object.values(report.device.heapPeakMiB))
          : "-",
        ...phases.map((phase) =>
          report.device?.ms[phase] === undefined
            ? "-"
            : `${report.device.ms[phase]} (${report.footprint.byPhase[phase] ?? "-"})`,
        ),
      ]),
    ),
    "",
    `Phone: ${reports[0]?.device?.userAgent ?? "no answer"}`,
  ].join("\n");
}
