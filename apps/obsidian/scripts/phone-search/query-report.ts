import { REPLICA_CACHE_BYTES } from "@zotlit/zotero-reads/worker/replica-driver.ts";

import type { WorkerSample } from "./transport.ts";

export const LIMITS = {
  workerFloorMiB: 32,
  sqliteCeilingMiB: REPLICA_CACHE_BYTES / (1024 * 1024) + 4,
  workerStopMs: 100,
  interfaceBlockMs: 50,
  pickerKeyMs: 50,
} as const;

export const CONTROL_SURFACE = "Control: a note with no Query View";

export const PHONE_CELLS = ["suggester", "library"] as const;

export function phoneCells(
  value: string | undefined,
): (typeof PHONE_CELLS)[number] | undefined {
  if (!value) return undefined;
  const cells = PHONE_CELLS.find((known) => known === value);
  if (!cells)
    throw new Error(
      `PHONE_CELLS is "${value}": set it to ${PHONE_CELLS.join(" or ")}, or unset it to run every cell`,
    );
  return cells;
}

export interface SurfaceRun {
  readonly readyMs: number | null;
  readonly firstRowMs: number | null;
  readonly rows: number;
  readonly longestBlockMs: number;
  readonly blocksOver50: number;
  readonly refused: readonly string[];
  readonly attribution: boolean;
  readonly tasks: readonly FrameTask[];
  readonly webContentMiB: number | null;
  readonly worker: WorkerSample | null;
  readonly load: number;
  readonly query?: string;
  readonly matched?: number | null;
  readonly settledMs?: number;
}

export interface QueryCell {
  readonly surface: string;
  readonly items: number;
  readonly detail: string;
  readonly runs: readonly SurfaceRun[];
}

export interface PickerAnswer {
  readonly q: string;
  readonly openMs: number | null;
  readonly keys: readonly (number | null)[];
  readonly splits?: readonly KeySplit[];
  readonly pickReadMs?: number | null;
  readonly rows: number;
}

export interface KeySplit {
  readonly callMs: number | null;
  readonly answerMs: number | null;
  readonly shownMs: number | null;
  readonly waitMs?: number | null;
  readonly triggerMs?: number | null;
  readonly drawMs?: number | null;
  readonly ownMs?: number | null;
}

export interface PickerRun {
  readonly readyMs: number | null;
  readonly answers: readonly PickerAnswer[];
  readonly control?: readonly PickerAnswer[];
  readonly longestBlockMs: number;
  readonly blocksOver50: number;
  readonly webContentMiB: number | null;
  readonly worker: WorkerSample | null;
  readonly load: number;
}

export interface PickerCell {
  readonly items: number;
  readonly runs: readonly PickerRun[];
}

export interface FrameTask {
  readonly startMs: number;
  readonly durationMs: number;
  readonly longestScriptMs: number;
  readonly zotlit: boolean;
  readonly scripts: readonly string[];
}

export interface ImeRun {
  readonly query: string;
  readonly attribution: boolean;
  readonly keyToFrameMs: readonly (number | null)[];
  readonly longestFrameGapMs: number;
  readonly tasks: readonly FrameTask[];
  readonly longTasksMs: readonly number[];
  readonly rows: number;
  readonly typed: string;
  readonly load: number;
}

export interface ImeCell {
  readonly items: number;
  readonly method: string;
  readonly runs: readonly ImeRun[];
}

export interface ScopedAnswer {
  readonly q: string;
  readonly ms: number;
  readonly hits: number;
}

export interface ScopedRun {
  readonly answers: readonly ScopedAnswer[];
  readonly worker: WorkerSample | null;
  readonly load: number;
}

export interface ScopedCell {
  readonly items: number;
  readonly libraryID: number;
  readonly libraryItems: number | null;
  readonly runs: readonly ScopedRun[];
}

export interface QueryPassReport {
  readonly phone: string;
  readonly memory: string;
  readonly commit: string;
  readonly profile: string;
  readonly firstSyncMs: Readonly<Record<number, number | null>>;
  readonly cells: readonly QueryCell[];
  readonly pickers: readonly PickerCell[];
  readonly ime: readonly ImeCell[];
  readonly scoped?: readonly ScopedCell[];
  readonly failure?: string;
}

const percentile = (values: readonly number[], share: number) => {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[
    Math.min(sorted.length - 1, Math.ceil(share * sorted.length) - 1)
  ];
};

export function sampleLine(
  {
    surface,
    items,
    sample,
  }: {
    readonly surface: string;
    readonly items: number;
    readonly sample: number;
  },
  run: SurfaceRun,
): string {
  const firstRow =
    run.firstRowMs === null ? "no first row" : `first row ${run.firstRowMs} ms`;
  const refused =
    run.refused.length > 0 ? `, refused: ${run.refused.join("; ")}` : "";
  return `${surface} at ${items} items, run ${sample}: ${firstRow}, longest block ${run.longestBlockMs} ms${refused}`;
}

export function spread(values: readonly (number | null)[]): string {
  const known = values.filter((value) => value !== null);
  if (known.length === 0) return "-";
  const low = Math.min(...known);
  const high = Math.max(...known);
  const median = percentile(known, 0.5)!;
  const missing = values.length - known.length;
  return `${median} (${low}–${high})${missing > 0 ? `, ${missing} none` : ""}`;
}

export const workerPeakMiB = (sample: WorkerSample | null): number | null =>
  sample?.heapPeakMiB === null ||
  sample?.heapPeakMiB === undefined ||
  sample.wasmMiB === null
    ? null
    : Math.round((sample.heapPeakMiB + sample.wasmMiB) * 10) / 10;

const workerProblems = (
  what: string,
  runs: readonly { readonly worker: WorkerSample | null }[],
) =>
  runs.flatMap(({ worker }, index) => {
    const peak = workerPeakMiB(worker);
    return [
      ...(peak !== null && peak > LIMITS.workerFloorMiB
        ? [
            `${what}, run ${index + 1}: the Worker peaked at ${peak} MiB, above the ${LIMITS.workerFloorMiB} MiB floor`,
          ]
        : []),
      ...(worker?.wasmMiB !== null &&
      worker?.wasmMiB !== undefined &&
      worker.wasmMiB > LIMITS.sqliteCeilingMiB
        ? [
            `${what}, run ${index + 1}: the SQLite wasm memory reached ${worker.wasmMiB} MiB, above the ${LIMITS.sqliteCeilingMiB} MiB ceiling`,
          ]
        : []),
      ...(worker?.longestStopMs !== null &&
      worker?.longestStopMs !== undefined &&
      worker.longestStopMs > LIMITS.workerStopMs
        ? [
            `${what}, run ${index + 1}: the Worker stopped for ${worker.longestStopMs} ms, above ${LIMITS.workerStopMs} ms`,
          ]
        : []),
    ];
  });

const blockProblems = (
  what: string,
  runs: readonly { readonly longestBlockMs: number }[],
) =>
  runs.flatMap(({ longestBlockMs }, index) =>
    longestBlockMs > LIMITS.interfaceBlockMs
      ? [
          `${what}, run ${index + 1}: the interface was blocked for ${longestBlockMs} ms, above ${LIMITS.interfaceBlockMs} ms`,
        ]
      : [],
  );

const zotlitTasks = (
  runs: readonly { readonly tasks: readonly FrameTask[] }[],
) => runs.flatMap(({ tasks }) => tasks.filter(({ zotlit }) => zotlit));

const taskProblems = (
  what: string,
  runs: readonly { readonly tasks: readonly FrameTask[] }[],
) =>
  runs.flatMap(({ tasks }, index) =>
    tasks
      .filter(
        ({ zotlit, durationMs }) =>
          zotlit && durationMs > LIMITS.interfaceBlockMs,
      )
      .map(
        ({ durationMs, scripts }) =>
          `${what}, run ${index + 1}: a ZotLit task of ${durationMs} ms, above ${LIMITS.interfaceBlockMs} ms (${scripts.join("; ")})`,
      ),
  );

const longestZotlitTask = (
  runs: readonly {
    readonly attribution: boolean;
    readonly tasks: readonly FrameTask[];
  }[],
) => {
  if (!runs.every(({ attribution }) => attribution)) return "not measured";
  const tasks = zotlitTasks(runs);
  return tasks.length > 0
    ? Math.max(...tasks.map(({ durationMs }) => durationMs))
    : "-";
};

export function cellProblems(cell: QueryCell): string[] {
  const what = `${cell.surface} at ${cell.items} items`;
  return [
    ...cell.runs.flatMap((run, index) =>
      run.firstRowMs === null && run.refused.length === 0
        ? [`${what}, run ${index + 1}: no row was visible`]
        : [],
    ),
    ...blockProblems(what, cell.runs),
    ...taskProblems(what, cell.runs),
    ...workerProblems(what, cell.runs),
  ];
}

export const refusals = (cell: QueryCell): number =>
  cell.runs.filter(({ refused }) => refused.length > 0).length;

export const pickerKeys = (cell: PickerCell): (number | null)[] =>
  cell.runs.flatMap(({ answers }) => answers.flatMap(({ keys }) => keys));

export function pickerProblems(cell: PickerCell): string[] {
  const what = `The Citation Suggester at ${cell.items} items`;
  const keys = pickerKeys(cell);
  const known = keys.filter((key) => key !== null);
  const own = cell.runs.flatMap(({ answers }) =>
    answers.flatMap(({ splits }) =>
      (splits ?? []).flatMap(({ ownMs }) => (ownMs == null ? [] : [ownMs])),
    ),
  );
  const p95 = own.length > 0 ? percentile(own, 0.95)! : null;
  return [
    ...(keys.length > known.length
      ? [
          `${what}: ${keys.length - known.length} of ${keys.length} keys showed no answer in 3 s`,
        ]
      : []),
    ...(p95 !== null && p95 > LIMITS.pickerKeyMs
      ? [
          `${what}: the p95 of the part of each key that ZotLit owns is ${p95} ms, above ${LIMITS.pickerKeyMs} ms`,
        ]
      : []),
    ...blockProblems(what, cell.runs),
    ...workerProblems(what, cell.runs),
  ];
}

export function scopedProblems(cell: ScopedCell): string[] {
  const what = `The search of Library ${cell.libraryID} alone at ${cell.items} items`;
  return cell.runs.flatMap(({ worker }, index) =>
    worker?.longestStopMs != null && worker.longestStopMs > LIMITS.workerStopMs
      ? [
          `${what}, run ${index + 1}: the Worker stopped for ${worker.longestStopMs} ms, above ${LIMITS.workerStopMs} ms`,
        ]
      : [],
  );
}

export function imeProblems(cell: ImeCell): string[] {
  const what = `The typing in the Citation Suggester at ${cell.items} items`;
  return cell.runs.flatMap((run, index) => {
    const which = `${what}, run ${index + 1}`;
    const missed = run.keyToFrameMs.filter((ms) => ms === null).length;
    return [
      ...(run.typed.endsWith(run.query)
        ? []
        : [`${which}: the note shows "${run.typed}", not the typed query`]),
      ...(missed > 0 ? [`${which}: ${missed} keys had no next frame`] : []),
      ...(!run.attribution && run.longestFrameGapMs > LIMITS.interfaceBlockMs
        ? [
            `${which}: a frame gap of ${run.longestFrameGapMs} ms, above ${LIMITS.interfaceBlockMs} ms (this phone gives no script attribution)`,
          ]
        : []),
      ...run.tasks
        .filter(
          ({ longestScriptMs }) => longestScriptMs > LIMITS.interfaceBlockMs,
        )
        .map(
          ({ longestScriptMs, scripts }) =>
            `${which}: a script of ${longestScriptMs} ms on the keystroke path, above ${LIMITS.interfaceBlockMs} ms (${scripts.join("; ")})`,
        ),
    ];
  });
}

export function queryProblems(report: QueryPassReport): string[] {
  return [
    ...(report.failure ? [`the query pass stopped: ${report.failure}`] : []),
    ...report.cells.flatMap(cellProblems),
    ...report.pickers.flatMap(pickerProblems),
    ...report.ime.flatMap(imeProblems),
    ...(report.scoped ?? []).flatMap(scopedProblems),
  ];
}

const keySpread = (keys: readonly (number | null)[]) => {
  const known = keys.filter((key) => key !== null);
  return known.length > 0
    ? `p50 ${percentile(known, 0.5)} / p95 ${percentile(known, 0.95)}`
    : "-";
};

const row = (cells: readonly unknown[]) =>
  `| ${cells.map(String).join(" | ")} |`;

const against = (values: readonly (number | null)[], limit: number) => {
  const known = values.filter((value) => value !== null);
  if (known.length === 0) return "not measured";
  const above = known.filter((value) => value > limit).length;
  return `${spread(values)} ${above > 0 ? `**BREACH** in ${above} of ${known.length}` : "inside"}`;
};

const blocksOf = (cell: QueryCell) =>
  cell.runs.map(({ longestBlockMs }) => longestBlockMs);
const stopsOf = (cell: QueryCell) =>
  cell.runs.map(({ worker }) => worker?.longestStopMs ?? null);

function limitRows(cells: readonly QueryCell[]): string[] {
  if (cells.length === 0) return [];
  return [
    "",
    row([
      "Against the limits",
      "Items",
      `Worker peak MiB (floor ${LIMITS.workerFloorMiB})`,
      `SQLite wasm MiB (ceiling ${LIMITS.sqliteCeilingMiB})`,
      `Longest Worker stop ms (limit ${LIMITS.workerStopMs})`,
      `Longest interface block ms (limit ${LIMITS.interfaceBlockMs})`,
      "Control: longest interface block ms",
      "Control: longest Worker stop ms",
    ]),
    row(Array.from({ length: 8 }, () => "---")),
    ...cells.map((cell) => {
      const control = cells.find(
        ({ surface, items }) =>
          surface === CONTROL_SURFACE && items === cell.items,
      );
      return row([
        cell.surface,
        cell.items,
        against(
          cell.runs.map(({ worker }) => workerPeakMiB(worker)),
          LIMITS.workerFloorMiB,
        ),
        against(
          cell.runs.map(({ worker }) => worker?.wasmMiB ?? null),
          LIMITS.sqliteCeilingMiB,
        ),
        against(stopsOf(cell), LIMITS.workerStopMs),
        against(blocksOf(cell), LIMITS.interfaceBlockMs),
        control ? spread(blocksOf(control)) : "-",
        control ? spread(stopsOf(control)) : "-",
      ]);
    }),
  ];
}

const searchLines = (cells: readonly QueryCell[]) =>
  cells.flatMap((cell) => {
    const searches = new Set(
      cell.runs.flatMap(({ query, matched }) =>
        query === undefined
          ? []
          : [`"${query}" with ${matched ?? "no"} matches`],
      ),
    );
    const settled = spread(cell.runs.map(({ settledMs }) => settledMs ?? null));
    return searches.size > 0
      ? [
          `${cell.surface} at ${cell.items} items: ${[...searches].join(", ")}. Before the search, the reads of Recent ended by ${settled} ms after the command.`,
        ]
      : [];
  });

const KEY_PARTS = [
  "waitMs",
  "triggerMs",
  "answerMs",
  "drawMs",
  "ownMs",
  "shownMs",
] as const;

const keyParts = (answers: readonly PickerAnswer[]) => {
  const splits = answers.flatMap((answer) => answer.splits ?? []);
  return KEY_PARTS.map((part) =>
    keySpread(splits.map((split) => split[part] ?? null)),
  );
};

export function queryMarkdown(
  report: QueryPassReport,
  problems: readonly string[],
): string {
  const worker = (
    runs: readonly { readonly worker: WorkerSample | null }[],
  ) => [
    spread(runs.map(({ worker }) => workerPeakMiB(worker))),
    spread(runs.map(({ worker }) => worker?.wasmMiB ?? null)),
    spread(runs.map(({ worker }) => worker?.longestStopMs ?? null)),
  ];
  const load = (runs: readonly { readonly load: number }[]) =>
    spread(runs.map(({ load }) => Math.round(load * 10) / 10));
  return [
    row([
      "Cell",
      "Items",
      "Samples",
      "Time to the first row ms",
      `${report.memory} peak MiB`,
      "Longest interface block ms",
      "Longest ZotLit task ms",
      "Worker peak MiB (JS heap + wasm)",
      `Worker wasm MiB (ceiling ${LIMITS.sqliteCeilingMiB})`,
      "Longest Worker stop ms",
      "Refused",
      "Load (1 min)",
    ]),
    row(Array.from({ length: 12 }, () => "---")),
    ...report.cells.map((cell) =>
      row([
        `${cell.surface} (${cell.detail})`,
        cell.items,
        cell.runs.length,
        spread(cell.runs.map(({ firstRowMs }) => firstRowMs)),
        spread(cell.runs.map(({ webContentMiB }) => webContentMiB)),
        spread(cell.runs.map(({ longestBlockMs }) => longestBlockMs)),
        longestZotlitTask(cell.runs),
        ...worker(cell.runs),
        `${refusals(cell)} of ${cell.runs.length}`,
        load(cell.runs),
      ]),
    ),
    ...report.pickers.map((cell) =>
      row([
        "Citation Suggester, each key",
        cell.items,
        `${cell.runs.length} x ${pickerKeys(cell).length / Math.max(1, cell.runs.length)} keys`,
        keySpread(pickerKeys(cell)),
        spread(cell.runs.map(({ webContentMiB }) => webContentMiB)),
        spread(cell.runs.map(({ longestBlockMs }) => longestBlockMs)),
        "not measured",
        ...worker(cell.runs),
        "-",
        load(cell.runs),
      ]),
    ),
    ...limitRows(report.cells),
    ...(report.ime.length > 0
      ? [
          "",
          row([
            "Typing in the Citation Suggester",
            "Items",
            "Samples",
            "Key to next frame ms",
            "Longest frame gap ms",
            "Tasks over 50 ms (ZotLit / all)",
            "Longest script in a long frame ms",
            "Load (1 min)",
          ]),
          row(Array.from({ length: 8 }, () => "---")),
          ...report.ime.map((cell) => {
            const tasks = cell.runs.flatMap(({ tasks }) => tasks);
            return row([
              cell.method,
              cell.items,
              `${cell.runs.length} x ${cell.runs[0]?.keyToFrameMs.length ?? 0} keys`,
              keySpread(cell.runs.flatMap(({ keyToFrameMs }) => keyToFrameMs)),
              spread(
                cell.runs.map(({ longestFrameGapMs }) => longestFrameGapMs),
              ),
              cell.runs.every(({ attribution }) => attribution)
                ? `${zotlitTasks(cell.runs).length} / ${tasks.length}`
                : "not measured",
              cell.runs.every(({ attribution }) => attribution)
                ? Math.max(
                    0,
                    ...tasks.map(({ longestScriptMs }) => longestScriptMs),
                  )
                : "not measured",
              load(cell.runs),
            ]);
          }),
        ]
      : []),
    ...(report.pickers.length > 0
      ? [
          "",
          row([
            "Parts of each key",
            "Items",
            "Wait of Obsidian before the trigger ms",
            "onTrigger ms",
            "Answer ms",
            "Draw ms",
            "Call of getSuggestions to shown ms (limit: p95 50)",
            "Key to shown ms",
            "Read of the Item at the pick ms",
          ]),
          row(Array.from({ length: 9 }, () => "---")),
          ...report.pickers.flatMap((cell) => [
            row([
              "Citation Suggester",
              cell.items,
              ...keyParts(cell.runs.flatMap(({ answers }) => answers)),
              keySpread(
                cell.runs.flatMap(({ answers }) =>
                  answers.map(({ pickReadMs }) => pickReadMs ?? null),
                ),
              ),
            ]),
            row([
              "Control: a suggester that answers at once",
              cell.items,
              ...keyParts(cell.runs.flatMap(({ control }) => control ?? [])),
              "-",
            ]),
          ]),
        ]
      : []),
    ...((report.scoped ?? []).length > 0
      ? [
          "",
          row([
            "Scoped search",
            "Items",
            "Samples",
            "Answer ms",
            "Longest Worker stop ms",
            "Load (1 min)",
          ]),
          row(Array.from({ length: 6 }, () => "---")),
          ...(report.scoped ?? []).map((cell) => {
            const answers = cell.runs.flatMap(({ answers }) =>
              answers.map(({ ms }) => ms),
            );
            return row([
              `Search of Library ${cell.libraryID} alone (${cell.libraryItems ?? "-"} items), a short prefix`,
              cell.items,
              `${cell.runs.length} runs, ${answers.length} queries`,
              answers.length > 0
                ? `p50 ${percentile(answers, 0.5)} / max ${Math.max(...answers)}`
                : "-",
              spread(
                cell.runs.map(({ worker }) => worker?.longestStopMs ?? null),
              ),
              load(cell.runs),
            ]);
          }),
        ]
      : []),
    "",
    `Phone: ${report.phone}. Commit: ${report.commit}. Library profile: ${report.profile}.`,
    `First sync ms: ${Object.entries(report.firstSyncMs)
      .map(([items, ms]) => `${items} items ${ms ?? "-"}`)
      .join(", ")}`,
    ...searchLines(report.cells),
    "",
    ...(problems.length > 0
      ? problems.map((problem) => `- ${problem}`)
      : ["No problem."]),
  ].join("\n");
}
