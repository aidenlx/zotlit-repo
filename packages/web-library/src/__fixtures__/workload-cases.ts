import { regex } from "arkregex";

import type { FakeZoteroApi } from "./fake-zotero-api.ts";
import type { GeneratedAccount } from "./workload-library.ts";
import { generateAccount } from "./workload-library.ts";
import type {
  ChangeSetName,
  Frequency,
  LibrarySnapshot,
  ProfileName,
} from "./workload-profiles.ts";
import {
  CHANGE_SET_NAMES,
  CHANGE_SETS,
  changeRandom,
  FREQUENCIES,
  PROFILE_NAMES,
  PROFILES,
  snapshotApi,
} from "./workload-profiles.ts";

export const WORKLOAD_SCHEMA = "zotlit-replica-workloads/1";

export type CaseChange = ChangeSetName | "first-build";

export interface WorkloadCase {
  readonly name: string;
  readonly profile: ProfileName;
  readonly scale: number;
  readonly seed: number;
  readonly change: CaseChange;
  readonly frequency: Frequency;
  readonly size: number | null;
  readonly description: string;
}

export const caseName = ({
  profile,
  scale,
  seed,
  change,
}: Pick<WorkloadCase, "profile" | "scale" | "seed" | "change">): string =>
  `${profile}@${scale}#${seed}/${change}`;

const CASE_NAME = regex(
  "^(?<profile>[a-z-]+)@(?<scale>[0-9.]+)#(?<seed>[0-9]+)/(?<change>[a-z-]+)$",
);

function workloadCase(
  parts: Pick<WorkloadCase, "profile" | "scale" | "seed" | "change">,
): WorkloadCase {
  const { profile, scale, change } = parts;
  const size =
    change === "first-build"
      ? null
      : CHANGE_SETS[change].size(PROFILES[profile].account(scale));
  const what =
    change === "first-build"
      ? "The first download of the whole account."
      : CHANGE_SETS[change].describe(size);
  const frequency: Frequency =
    change === "first-build" || PROFILES[profile].optIn
      ? "rare"
      : CHANGE_SETS[change].frequency;
  return {
    name: caseName(parts),
    ...parts,
    frequency,
    size,
    description: `${PROFILES[profile].description} ${what}`,
  };
}

export function parseCaseName(name: string): WorkloadCase {
  const groups = CASE_NAME.exec(name)?.groups;
  if (!groups) throw new Error(`Not a workload case name: ${name}`);
  const profile = PROFILE_NAMES.find((known) => known === groups.profile);
  if (!profile) throw new Error(`Unknown profile in ${name}`);
  const change =
    groups.change === "first-build"
      ? "first-build"
      : PROFILES[profile].changes.find((known) => known === groups.change);
  if (!change) {
    const known = CHANGE_SET_NAMES.some((set) => set === groups.change);
    throw new Error(
      known
        ? `The ${profile} profile has no change set ${groups.change}; it has ${PROFILES[profile].changes.join(", ")}`
        : `Unknown change set in ${name}`,
    );
  }
  const scale = Number(groups.scale);
  const seed = Number(groups.seed);
  if (!(scale > 0) || !Number.isInteger(seed))
    throw new Error(`Bad scale or seed in ${name}`);
  const parsed = workloadCase({ profile, scale, seed, change });
  if (parsed.name !== name)
    throw new Error(`Write the case as ${parsed.name}, not ${name}`);
  return parsed;
}

export interface CaseSelection {
  readonly scale?: number;
  readonly seed?: number;
  readonly profiles?: readonly ProfileName[];
  readonly changes?: readonly ChangeSetName[];
  readonly optIn?: boolean;
}

export function workloadCases({
  scale = 1,
  seed = 1,
  profiles,
  changes,
  optIn = false,
}: CaseSelection = {}): WorkloadCase[] {
  const chosen =
    profiles && profiles.length > 0
      ? profiles
      : PROFILE_NAMES.filter((name) => optIn || !PROFILES[name].optIn);
  const missing = (changes ?? []).filter(
    (change) =>
      !chosen.some((profile) => PROFILES[profile].changes.includes(change)),
  );
  if (missing.length > 0)
    throw new Error(
      `No chosen profile (${chosen.join(", ")}) has the change set ${missing.join(", ")}`,
    );
  return chosen.flatMap((profile) =>
    (["first-build", ...PROFILES[profile].changes] as CaseChange[])
      .filter(
        (change) =>
          change === "first-build" ||
          !changes ||
          changes.length === 0 ||
          changes.includes(change),
      )
      .map((change) => workloadCase({ profile, scale, seed, change })),
  );
}

export interface LibraryCounts {
  readonly libraries: number;
  readonly regularItems: number;
  readonly notes: number;
  readonly attachments: number;
  readonly annotations: number;
  readonly collections: number;
  readonly objects: number;
}

export interface WorkloadSample {
  readonly totalMs: number;
  readonly downloadMs: number;
  readonly serveMs: number | null;
  readonly decodeMs: number | null;
  readonly stagingMs: number | null;
  readonly downloadCheckpointMs: number | null;
  readonly waitMs: number | null;
  readonly applyMs: number | null;
  readonly applyStepsMs: number | null;
  readonly commitMs: number | null;
  readonly indexMs: number | null;
  readonly publishMs: number | null;
  readonly checkpointMs: number | null;
  readonly readGateClosedMs: number | null;
  readonly firstBorrowMs: number | null;
  readonly firstReadMs: number | null;
  readonly applies: number | null;
  readonly stageWrites: number | null;
  readonly stageStatements: number | null;
  readonly stageChanges: number | null;
  readonly applyStatements: number | null;
  readonly applyChanges: number | null;
  readonly requests: number | null;
  readonly fetchedObjects: number | null;
  readonly changedObjects: number;
  readonly fileBytes: number | null;
  readonly memoryStartBytes: number | null;
  readonly memoryPeakBytes: number | null;
  readonly memoryPeakDeltaBytes: number | null;
  readonly memoryKind: "rss" | "jsHeap" | null;
}

export type WorkloadMetric = Exclude<keyof WorkloadSample, "memoryKind">;

export const WORKLOAD_METRICS: readonly WorkloadMetric[] = [
  "totalMs",
  "downloadMs",
  "serveMs",
  "decodeMs",
  "stagingMs",
  "downloadCheckpointMs",
  "waitMs",
  "applyMs",
  "applyStepsMs",
  "commitMs",
  "indexMs",
  "publishMs",
  "checkpointMs",
  "readGateClosedMs",
  "firstBorrowMs",
  "firstReadMs",
  "applies",
  "stageWrites",
  "stageStatements",
  "stageChanges",
  "applyStatements",
  "applyChanges",
  "requests",
  "fetchedObjects",
  "changedObjects",
  "fileBytes",
  "memoryStartBytes",
  "memoryPeakBytes",
  "memoryPeakDeltaBytes",
];

export type WorkloadSummary = Readonly<Record<WorkloadMetric, number | null>>;

export interface WorkloadCaseResult {
  readonly case: string;
  readonly profile: ProfileName;
  readonly change: CaseChange;
  readonly frequency: Frequency;
  readonly scale: number;
  readonly seed: number;
  readonly library: LibraryCounts;
  readonly runs: readonly WorkloadSample[];
  readonly median: WorkloadSummary;
  readonly max: WorkloadSummary;
  readonly checks: WorkloadChecks;
  readonly differences: readonly unknown[];
}

export type CheckOutcome = "pass" | "fail" | "skipped";

export interface WorkloadChecks {
  readonly library: CheckOutcome;
  readonly rebuild: CheckOutcome;
  readonly nextSync: CheckOutcome;
  readonly skippedBecause: string | null;
}

export const checksFailed = (checks: WorkloadChecks): boolean =>
  checks.library === "fail" ||
  checks.rebuild === "fail" ||
  checks.nextSync === "fail";

export interface WorkloadHost {
  readonly kind: string;
  readonly driver: string;
  readonly cpu?: string;
  readonly cores?: number;
  readonly memoryGB?: number;
  readonly platform?: string;
  readonly runtime?: string;
  readonly load?: {
    readonly start: readonly number[];
    readonly end: readonly number[];
  } | null;
  readonly commit?: string | null;
  readonly branch?: string | null;
  readonly dirty?: boolean;
  readonly startedAt: string;
  readonly endedAt: string;
}

export interface WorkloadResultFile {
  readonly schema: typeof WORKLOAD_SCHEMA;
  readonly host: WorkloadHost;
  readonly parameters: Readonly<Record<string, unknown>>;
  readonly results: readonly WorkloadCaseResult[];
}

const middle = (values: readonly number[]) => {
  const sorted = values.toSorted((a, b) => a - b);
  const half = sorted.length >> 1;
  return sorted.length % 2 === 1
    ? sorted[half]!
    : (sorted[half - 1]! + sorted[half]!) / 2;
};

export function summariseWorkloadRuns(runs: readonly WorkloadSample[]): {
  readonly median: WorkloadSummary;
  readonly max: WorkloadSummary;
} {
  const pick = (choose: (values: readonly number[]) => number) =>
    Object.fromEntries(
      WORKLOAD_METRICS.map((metric) => {
        const values = runs
          .map((run) => run[metric])
          .filter((value): value is number => value !== null);
        return [metric, values.length === 0 ? null : choose(values)];
      }),
    ) as WorkloadSummary;
  return { median: pick(middle), max: pick((values) => Math.max(...values)) };
}

export function workloadCaseResult(
  host: string,
  workload: WorkloadCase,
  outcome: Pick<
    WorkloadCaseResult,
    "library" | "runs" | "checks" | "differences"
  >,
): WorkloadCaseResult {
  return {
    case: workload.name,
    profile: workload.profile,
    change: workload.change,
    frequency:
      host === "desktop" || host === "node" ? "rare" : workload.frequency,
    scale: workload.scale,
    seed: workload.seed,
    ...outcome,
    ...summariseWorkloadRuns(outcome.runs),
  };
}

const ms = (value: number | null) =>
  value === null ? "–" : value >= 100 ? value.toFixed(0) : value.toFixed(1);
const count = (value: number | null) =>
  value === null ? "–" : Math.round(value).toLocaleString("en-US");
const megabytes = (value: number | null) =>
  value === null ? "–" : (value / 1024 / 1024).toFixed(1);

export function applyMicrosPerChanged(
  result: WorkloadCaseResult,
): number | null {
  const changed = result.median.changedObjects ?? 0;
  const apply = result.median.applyMs;
  return changed === 0 || apply === null ? null : (apply * 1000) / changed;
}

const timed = (
  title: string,
  metric: WorkloadMetric,
): readonly [string, (result: WorkloadCaseResult) => string] => [
  title,
  (result) => `${ms(result.median[metric])} / ${ms(result.max[metric])}`,
];

const checkCell = ({ checks }: WorkloadCaseResult) =>
  [
    `library ${checks.library}`,
    `rebuild ${checks.rebuild}`,
    `next sync ${checks.nextSync}`,
    ...(checks.skippedBecause ? [`(${checks.skippedBecause})`] : []),
  ].join(", ");

const COLUMNS: readonly (readonly [
  string,
  (result: WorkloadCaseResult) => string,
])[] = [
  ["Case", (result) => result.case],
  ["Class", (result) => result.frequency],
  ["Library objects", (result) => count(result.library.objects)],
  ["Changed", (result) => count(result.median.changedObjects)],
  timed("Total", "totalMs"),
  timed("Download", "downloadMs"),
  timed("· Serve", "serveMs"),
  timed("· Decode", "decodeMs"),
  timed("· Staging", "stagingMs"),
  timed("· Download checkpoint", "downloadCheckpointMs"),
  timed("· Waits", "waitMs"),
  timed("Apply", "applyMs"),
  timed("· Apply steps", "applyStepsMs"),
  timed("· Commit", "commitMs"),
  timed("· Index", "indexMs"),
  timed("Publish", "publishMs"),
  timed("Checkpoint", "checkpointMs"),
  timed("Gate closed", "readGateClosedMs"),
  timed("First borrow", "firstBorrowMs"),
  timed("First read", "firstReadMs"),
  ["Apply statements", (result) => count(result.median.applyStatements)],
  ["Apply rows", (result) => count(result.median.applyChanges)],
  ["Fetched objects", (result) => count(result.median.fetchedObjects)],
  ["File MB", (result) => megabytes(result.median.fileBytes)],
  ["RSS start MB", (result) => megabytes(result.median.memoryStartBytes)],
  ["RSS peak MB (max)", (result) => megabytes(result.max.memoryPeakBytes)],
  [
    "RSS growth MB (max)",
    (result) => megabytes(result.max.memoryPeakDeltaBytes),
  ],
  ["Apply µs / changed", (result) => ms(applyMicrosPerChanged(result))],
  ["Checks", checkCell],
];

const RANKED_PER_CLASS = 5;

export function workloadMarkdown(
  file: WorkloadResultFile,
  title = "Replica Workloads",
): string {
  const byClass = FREQUENCIES.flatMap((frequency) =>
    file.results.filter((result) => result.frequency === frequency),
  );
  const ranked = FREQUENCIES.flatMap((frequency) =>
    byClass
      .filter(
        (result) =>
          result.frequency === frequency &&
          result.change !== "first-build" &&
          (result.median.changedObjects ?? 0) > 0,
      )
      .map((result) => ({ result, cost: applyMicrosPerChanged(result) ?? 0 }))
      .sort((a, b) => b.cost - a.cost)
      .slice(0, RANKED_PER_CLASS),
  );
  const builds = file.results
    .filter((result) => result.change === "first-build")
    .map((result) => ({
      result,
      cost:
        ((result.median.applyMs ?? 0) * 1000) /
        Math.max(1, result.library.objects),
    }))
    .sort((a, b) => b.cost - a.cost);
  const row = (cells: readonly string[]) => `| ${cells.join(" | ")} |`;
  return [
    `# ${title}`,
    "",
    `Host: ${JSON.stringify(file.host)}`,
    "",
    `Parameters: ${JSON.stringify(file.parameters)}`,
    "",
    "Cases are grouped by how often a researcher meets them: common (many times a day), occasional (weekly), rare (a few times in a library's life). Times are the median / maximum of the runs, in milliseconds. A row marked · is a part of the row above it: Download = Serve + Decode + Staging + Download checkpoint + Waits, and Apply = Apply steps + Commit + Index (Apply runs from the begin of the apply transaction to the end of the search index step that follows its commit). Total = Download + Apply + Publish + Checkpoint, apart from scheduling between them. These sums hold for each run; a median or a maximum of a part can come from a different run than the median or maximum of its row, so the displayed values need not add up. Serve is the time in the fake Web API. Waits are the timed waits of the client that ran to their end, such as the restart delay after a library changed during the download. Decode is the rest of the download: requests, decoding and planning. Gate closed overlaps Apply, Publish and Checkpoint. First borrow and First read are counted from the end of the commit. A dash is a value this host does not measure.",
    "",
    row(COLUMNS.map(([title]) => title)),
    row(COLUMNS.map(() => "---")),
    ...FREQUENCIES.flatMap((frequency) => {
      const rows = byClass.filter((result) => result.frequency === frequency);
      return rows.length === 0
        ? []
        : [
            row(
              COLUMNS.map((_column, index) =>
                index === 0 ? `**${frequency}**` : "",
              ),
            ),
            ...rows.map((result) =>
              row(COLUMNS.map(([, cell]) => cell(result))),
            ),
          ];
    }),
    "",
    `## Highest apply time per changed object, ${RANKED_PER_CLASS} cases for each class`,
    "",
    row(["Class", "Case", "Changed", "Apply ms", "Apply µs / changed"]),
    row(["---", "---", "---", "---", "---"]),
    ...ranked.map(({ result, cost }) =>
      row([
        result.frequency,
        result.case,
        count(result.median.changedObjects),
        ms(result.median.applyMs),
        ms(cost),
      ]),
    ),
    "",
    "## First builds by apply time per library object",
    "",
    row(["Case", "Library objects", "Apply ms", "Apply µs / object"]),
    row(["---", "---", "---", "---"]),
    ...builds.map(({ result, cost }) =>
      row([
        result.case,
        count(result.library.objects),
        ms(result.median.applyMs),
        ms(cost),
      ]),
    ),
    "",
  ].join("\n");
}

export function countLibraries(api: FakeZoteroApi): LibraryCounts {
  const counts = {
    libraries: 1 + api.groups.size,
    regularItems: 0,
    notes: 0,
    attachments: 0,
    annotations: 0,
    collections: 0,
    objects: 0,
  };
  for (const library of [api.user, ...api.groups.values()]) {
    counts.collections += library.collections.size;
    for (const stored of library.items.values()) {
      const type = stored.data.itemType;
      if (type === "note") counts.notes++;
      else if (type === "attachment") counts.attachments++;
      else if (type === "annotation") counts.annotations++;
      else counts.regularItems++;
    }
  }
  counts.objects =
    counts.regularItems +
    counts.notes +
    counts.attachments +
    counts.annotations +
    counts.collections;
  return counts;
}

const libraryId = (library: FakeZoteroApi["user"]) =>
  `${library.ref.type}:${library.ref.id}`;

export function libraryVersions(api: FakeZoteroApi): Record<string, number> {
  return Object.fromEntries(
    [api.user, ...api.groups.values()].map((library) => [
      libraryId(library),
      library.version,
    ]),
  );
}

export function changedSince(
  api: FakeZoteroApi,
  versions: Readonly<Record<string, number>>,
): number {
  let changed = 0;
  for (const library of [api.user, ...api.groups.values()]) {
    const since = versions[libraryId(library)] ?? 0;
    for (const stored of library.items.values())
      if (stored.version > since) changed++;
    for (const stored of library.collections.values())
      if (stored.version > since) changed++;
    for (const deletion of library.deletions)
      if (deletion.version > since) changed++;
  }
  return changed;
}

export interface ServedWorkload {
  readonly case: string;
  readonly library: LibraryCounts;
  readonly generateMs: number | null;
}

export interface WorkloadController {
  readonly serve: (name: string) => ServedWorkload;
  readonly advance: (name: string) => {
    readonly case: string;
    readonly changedObjects: number;
  };
  readonly state: () => {
    readonly served: string | null;
    readonly advanced: boolean;
    readonly libraryVersions: Record<string, number>;
  };
}

export class WorkloadStateError extends Error {}

export function workloadController(
  api: FakeZoteroApi,
  { keep = 2 }: { readonly keep?: number } = {},
): WorkloadController {
  const empty = snapshotApi(api);
  const bases = new Map<
    string,
    {
      readonly account: GeneratedAccount;
      readonly snapshot: LibrarySnapshot;
      readonly library: LibraryCounts;
    }
  >();
  let served: WorkloadCase | null = null;
  let advanced = false;
  const baseOf = (workload: WorkloadCase) =>
    caseName({ ...workload, change: "first-build" });
  return {
    serve: (name) => {
      const workload = parseCaseName(name);
      const id = baseOf(workload);
      let base = bases.get(id);
      let generateMs: number | null = null;
      if (base) base.snapshot.restore();
      else {
        empty.restore();
        const began = performance.now();
        const account = generateAccount(
          api,
          PROFILES[workload.profile].account(workload.scale),
          workload.seed,
        );
        generateMs = performance.now() - began;
        base = {
          account,
          snapshot: snapshotApi(api),
          library: countLibraries(api),
        };
        bases.set(id, base);
        while (bases.size > keep) bases.delete(bases.keys().next().value!);
      }
      api.clearRules();
      served = workload;
      advanced = false;
      return { case: name, library: base.library, generateMs };
    },
    advance: (name) => {
      const workload = parseCaseName(name);
      if (!served || baseOf(served) !== baseOf(workload))
        throw new WorkloadStateError(`Serve ${name} before advancing it`);
      if (advanced)
        throw new WorkloadStateError(
          `${served.name} is advanced already; serve it again`,
        );
      const versions = libraryVersions(api);
      if (workload.change !== "first-build")
        CHANGE_SETS[workload.change].apply({
          api,
          account: bases.get(baseOf(workload))!.account,
          random: changeRandom(workload.seed, workload.change),
        });
      served = workload;
      advanced = true;
      return { case: name, changedObjects: changedSince(api, versions) };
    },
    state: () => ({
      served: served?.name ?? null,
      advanced,
      libraryVersions: libraryVersions(api),
    }),
  };
}
