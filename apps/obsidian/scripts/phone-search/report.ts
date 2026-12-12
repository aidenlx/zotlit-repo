import type { AnswerComparison } from "../__fixtures__/search-pass/host.ts";
import type {
  PassRecords,
  PassResult,
} from "../__fixtures__/search-pass/pass.ts";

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

export interface RecordRule {
  readonly key: string;
  readonly rule: string;
  readonly creators?: string;
  readonly holds?: readonly string[];
  readonly datedYear?: boolean;
}

export function recordProblems(
  { device, mac }: { readonly device: PassRecords; readonly mac: PassRecords },
  rules: readonly RecordRule[],
  yearOf: (date: string) => string,
): string[] {
  const stored = new Map(
    device.map(([key, creators, year, date]) => [
      key,
      { creators, year, date },
    ]),
  );
  const reference = new Map(
    mac.map(([key, creators, year, date]) => [key, { creators, year, date }]),
  );
  return rules.flatMap(({ key, rule, creators, holds, datedYear }) => {
    const record = stored.get(key);
    if (!record)
      return [`the phone stored no search record for the ${rule} item ${key}`];
    const expected = reference.get(key);
    return [
      ...(expected?.creators === record.creators &&
      expected.year === record.year
        ? []
        : [`the ${rule} record of ${key} differs from the Mac`]),
      ...(creators !== undefined && record.creators !== creators
        ? [
            `the ${rule} record of ${key} stores the creators "${record.creators}", not "${creators}"`,
          ]
        : []),
      ...(holds ?? []).flatMap((name) =>
        record.creators.includes(name)
          ? []
          : [`the ${rule} record of ${key} lost the creator "${name}"`],
      ),
      ...(datedYear && record.year !== yearOf(record.date)
        ? [
            `the ${rule} record of ${key} stores the year "${record.year}" for the date "${record.date}", not "${yearOf(record.date)}"`,
          ]
        : []),
    ];
  });
}

export function progressProblems(
  device: PassResult["summary"],
  mac: PassResult["summary"],
): string[] {
  const { firstBuildDone: done, firstBuildTotal: total } = device;
  const { syncBuildDone: syncDone, syncBuildTotal: syncTotal } = device;
  return [
    ...(syncTotal === null || syncTotal === 0
      ? ["the first sync with the search index showed no total of items"]
      : []),
    ...(syncTotal !== null && syncDone !== null && syncDone > syncTotal
      ? [`the first sync showed ${syncDone} done of ${syncTotal}`]
      : []),
    ...(syncTotal !== mac.syncBuildTotal
      ? [
          `the first sync showed a total of ${syncTotal} items, the Mac ${mac.syncBuildTotal}`,
        ]
      : []),
    ...(total === null || total === 0
      ? ["the first build of the search index showed no total of items"]
      : []),
    ...(total !== null && done !== null && done > total
      ? [`the first build showed ${done} done of ${total}`]
      : []),
    ...(total !== mac.firstBuildTotal
      ? [
          `the first build showed a total of ${total} items, the Mac ${mac.firstBuildTotal}`,
        ]
      : []),
  ];
}

export function restartProblems(
  restart: PassResult | null,
  comparison: AnswerComparison | null,
  budgetMiB: number,
): string[] {
  if (!restart || !comparison)
    return ["the phone returned no result after the restart"];
  const heap = Math.max(0, ...Object.values(restart.summary.heapPeakMiB));
  return [
    ...(restart.summary.failure
      ? [`the search after the restart failed: ${restart.summary.failure}`]
      : []),
    ...(restart.summary.firstBuildDone !== null
      ? [
          "the restart built the search index again instead of using the stored index",
        ]
      : []),
    ...(heap > budgetMiB
      ? [
          `the SQLite heap after the restart peaked at ${heap} MiB, above the budget of ${budgetMiB} MiB`,
        ]
      : []),
    ...(comparison.missing + comparison.extra + comparison.differ > 0
      ? [
          `after the restart ${comparison.differ} queries differ from the Mac, ${comparison.missing} have no answer and ${comparison.extra} are extra`,
        ]
      : []),
  ];
}

export interface PhoneReport {
  readonly size: number;
  readonly device: PassResult["summary"] | null;
  readonly restart?: PassResult["summary"] | null;
  readonly restartFootprint?: ReturnType<typeof footprintOf>;
  readonly mac: PassResult["summary"];
  readonly comparison: AnswerComparison | null;
  readonly footprint: ReturnType<typeof footprintOf>;
  readonly problems: readonly string[];
}

export function markdownOf(
  reports: readonly PhoneReport[],
  memory = "WebContent",
): string {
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
      `${memory} peak MiB`,
      "SQLite heap peak MiB",
      ...phases.map((phase) => `${phase} ms (MiB)`),
      "Done of total: first build / first sync",
      "Restart: engine + first answer ms (MiB)",
    ]),
    row(Array.from({ length: 9 + phases.length }, () => "---")),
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
        report.device
          ? `${report.device.firstBuildDone ?? "-"} of ${report.device.firstBuildTotal ?? "-"} / ${report.device.syncBuildDone ?? "-"} of ${report.device.syncBuildTotal ?? "-"}`
          : "-",
        report.restart?.ms.restartAnswer === undefined
          ? "-"
          : `${report.restart.ms.engineLoad} + ${report.restart.ms.restartAnswer} (${report.restartFootprint?.peakMiB ?? "-"})`,
      ]),
    ),
    "",
    `User agent of the page: ${reports[0]?.device?.userAgent ?? "no answer"}`,
    `Search budget of the SQLite heap on the phone: ${reports[0]?.device?.searchBudgetMiB ?? "-"} MiB`,
  ].join("\n");
}
