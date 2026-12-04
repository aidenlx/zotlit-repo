import type { PassResult } from "../__fixtures__/search-pass/pass.ts";

export interface PluginRowState {
  readonly searchIndex: string | null;
  readonly status: string | null;
  readonly secretKept: boolean;
  readonly records: Readonly<Record<string, unknown>>;
  readonly vaultPool: boolean;
  readonly lookup?: LookupState | null;
}

export interface LookupState {
  readonly _tag: string;
  readonly text?: string;
  readonly done?: number;
  readonly total?: number;
}

export interface PluginAnswer {
  readonly q: string;
  readonly ms: number;
  readonly keys?: readonly string[];
  readonly error?: string;
}

export interface PluginSync {
  readonly ms: number | null;
  readonly seen: readonly {
    readonly at: number;
    readonly searchIndex: string | null;
    readonly status: string | null;
    readonly lookup?: LookupState | null;
  }[];
  readonly duringSync: {
    readonly at: number;
    readonly searchIndex: string | null;
    readonly status: string | null;
    readonly lookup?: LookupState | null;
    readonly answers: readonly PluginAnswer[];
  } | null;
}

export interface PluginReport {
  readonly items: number;
  readonly firstSync?: PluginSync;
  readonly firstSearch?: readonly PluginAnswer[];
  readonly remove?: {
    readonly ms: number;
    readonly after: PluginRowState;
    readonly notices?: readonly string[];
    readonly logs?: readonly string[];
  };
  readonly afterRemove?: {
    readonly state: PluginRowState;
    readonly search: readonly PluginAnswer[];
  };
  readonly secondSync?: PluginSync;
  readonly secondSearch?: readonly PluginAnswer[];
  readonly restore?: { readonly same: boolean } | string;
  readonly failure?: string;
}

export interface PluginNames {
  readonly ready: string;
  readonly upToDate: string;
  readonly downloading: string;
  readonly keyRecord: string;
}

export type SyncStep = "ready" | "probe" | "wait";

export function syncStep(
  state: Pick<PluginRowState, "searchIndex" | "status">,
  names: Pick<PluginNames, "ready" | "upToDate" | "downloading">,
  probed: boolean,
): SyncStep {
  if (
    (state.status?.startsWith(names.upToDate) ?? false) &&
    state.searchIndex === names.ready
  )
    return "ready";
  const downloading = state.status?.startsWith(names.downloading) ?? false;
  return downloading && !probed ? "probe" : "wait";
}

export type PollStep =
  | { readonly kind: "wait"; readonly origin: number | null }
  | { readonly kind: "done"; readonly value: unknown }
  | { readonly kind: "fail"; readonly message: string };

export function pollStep(
  step: string,
  answer: { readonly status: number | null; readonly stdout: string },
  expected: { readonly id: string; readonly origin: number | null },
): PollStep {
  const { origin } = expected;
  if (answer.status === 2) return { kind: "wait", origin };
  if (answer.status !== 0)
    return {
      kind: "fail",
      message: `The poll of the plugin step ${step} exited ${answer.status}: ${answer.stdout.trim().slice(0, 500)}`,
    };
  const job = JSON.parse(answer.stdout.trim().split("\n").at(-1)!) as {
    readonly id?: string;
    readonly running?: boolean;
    readonly value?: string;
    readonly error?: string;
    readonly missing?: boolean;
    readonly origin: number;
  };
  const first = origin ?? job.origin;
  if (job.missing || Math.abs(job.origin - first) > 1000)
    return {
      kind: "fail",
      message: `The page on the phone reloaded during the plugin step ${step}`,
    };
  if (job.running || job.id !== expected.id)
    return { kind: "wait", origin: first };
  if (job.error !== undefined)
    return {
      kind: "fail",
      message: `The plugin step ${step} failed on the phone: ${job.error}`,
    };
  return { kind: "done", value: JSON.parse(job.value!) };
}

export function searchProblems(
  phone: readonly PluginAnswer[],
  mac: PassResult["answers"],
): string[] {
  const reference = new Map(
    mac.map(({ q, hits }) => [q, hits.slice(0, 20).map(([key]) => key)]),
  );
  return phone.flatMap(({ q, keys, error }) =>
    error !== undefined
      ? [`the search for "${q}" failed: ${error}`]
      : JSON.stringify(keys) === JSON.stringify(reference.get(q))
        ? []
        : [`the search for "${q}" gave other papers than the Mac`],
  );
}

function syncProblems(
  name: string,
  sync: PluginSync | undefined,
  ready: string,
): string[] {
  if (!sync) return [`the ${name} did not run`];
  const empty = (sync.duringSync?.answers ?? []).filter(
    ({ keys, error }) => error === undefined && keys?.length === 0,
  );
  return [
    ...(sync.ms === null
      ? [
          `the ${name} did not end with an up-to-date library and a ready search index`,
        ]
      : []),
    ...(sync.duringSync?.searchIndex === ready && empty.length > 0
      ? [
          `during the download of the ${name}, the Search index row showed "${ready}" and ${empty.length} searches gave no paper and no guidance`,
        ]
      : []),
  ];
}

export function pluginProblems(
  report: PluginReport,
  mac: PassResult["answers"],
  names: PluginNames,
): string[] {
  const { remove, afterRemove, restore } = report;
  return [
    ...(report.failure ? [`the plugin steps stopped: ${report.failure}`] : []),
    ...syncProblems("first sync", report.firstSync, names.ready),
    ...(report.firstSearch ? searchProblems(report.firstSearch, mac) : []),
    ...(!remove
      ? ["the removal of the data of this vault did not run"]
      : [
          ...(remove.after.vaultPool
            ? ["the removal kept the data of this vault on the phone"]
            : []),
          ...(remove.after.records[names.keyRecord] !== null
            ? ["the removal kept the link to the key"]
            : []),
          ...(remove.after.secretKept
            ? []
            : ["the removal deleted the key from the keychain"]),
        ]),
    ...(afterRemove?.search ?? [])
      .filter(({ keys }) => (keys?.length ?? 0) > 0)
      .map(
        ({ q }) =>
          `after the removal, the search for "${q}" still found papers`,
      ),
    ...syncProblems("new sync", report.secondSync, names.ready),
    ...(report.secondSearch ? searchProblems(report.secondSearch, mac) : []),
    ...(typeof restore === "object" && restore.same
      ? []
      : [
          `the restore of the test vault did not finish: ${typeof restore === "string" ? restore : restore ? "the restored files differ" : "it did not run"}`,
        ]),
  ];
}

const lookupText = (lookup: LookupState) =>
  lookup.text !== undefined
    ? `${lookup._tag}: ${lookup.text}`
    : lookup.done !== undefined
      ? `${lookup._tag} ${lookup.done} of ${lookup.total ?? "-"}`
      : lookup._tag;

const seconds = (ms: number | null | undefined) =>
  ms === null || ms === undefined ? "-" : `${(ms / 1000).toFixed(0)} s`;

export function pluginMarkdown(
  report: PluginReport,
  problems: readonly string[],
): string {
  const row = (cells: readonly unknown[]) =>
    `| ${cells.map(String).join(" | ")} |`;
  const shown = (sync: PluginSync | undefined) =>
    (sync?.seen ?? [])
      .map(
        ({ at, searchIndex, status, lookup }) =>
          `${seconds(at)}: ${searchIndex ?? "-"} / ${status ?? "-"}${lookup ? ` / lookup ${lookupText(lookup)}` : ""}`,
      )
      .join("<br>");
  return [
    row(["Step", "Time", "What the rows showed"]),
    row(["---", "---", "---"]),
    row(["First sync", seconds(report.firstSync?.ms), shown(report.firstSync)]),
    row([
      "Remove the data of this vault",
      `${report.remove?.ms ?? "-"} ms`,
      [
        report.afterRemove?.state.searchIndex ?? "-",
        ...(report.remove?.notices ?? []).map((notice) => `notice: ${notice}`),
        ...(report.remove?.logs ?? []).map((line) => `console: ${line}`),
      ].join("<br>"),
    ]),
    row(["New sync", seconds(report.secondSync?.ms), shown(report.secondSync)]),
    "",
    `Items: ${report.items}`,
    "",
    ...(problems.length > 0
      ? problems.map((problem) => `- ${problem}`)
      : ["No problem."]),
  ].join("\n");
}
