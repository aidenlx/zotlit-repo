import { describe, expect, it } from "vitest";

import type {
  ImeCell,
  ImeRun,
  PickerCell,
  QueryCell,
  QueryPassReport,
  ScopedCell,
  SurfaceRun,
} from "./query-report.ts";
import {
  cellProblems,
  CONTROL_SURFACE,
  imeProblems,
  phoneCells,
  pickerProblems,
  queryMarkdown,
  queryProblems,
  refusals,
  sampleLine,
  scopedProblems,
  spread,
  workerPeakMiB,
} from "./query-report.ts";

const run = (change: Partial<SurfaceRun> = {}): SurfaceRun => ({
  readyMs: 4000,
  firstRowMs: 180,
  rows: 12,
  longestBlockMs: 30,
  blocksOver50: 0,
  refused: [],
  attribution: true,
  tasks: [],
  webContentMiB: 410,
  worker: { longestStopMs: 40, heapPeakMiB: 18.5, wasmMiB: 6.2 },
  load: 3.14,
  ...change,
});

const cell = (runs: readonly SurfaceRun[]): QueryCell => ({
  surface: "Query File, Table",
  items: 10_000,
  detail: "all items by title, limit 100",
  runs,
});

const picker = (
  keys: readonly (number | null)[],
  own: readonly (number | null)[] = keys,
): PickerCell => ({
  items: 10_000,
  runs: [
    {
      readyMs: 4000,
      answers: [
        {
          q: "Smith",
          openMs: 90,
          keys,
          splits: own.map((ownMs) => ({
            callMs: 60,
            answerMs: ownMs,
            shownMs: ownMs === null ? null : 60 + ownMs,
            ownMs,
          })),
          pickReadMs: 35,
          rows: 20,
        },
      ],
      longestBlockMs: 20,
      blocksOver50: 0,
      webContentMiB: 400,
      worker: { longestStopMs: 10, heapPeakMiB: 17, wasmMiB: 6 },
      load: 2,
    },
  ],
});

const typing = (change: Partial<ImeRun> = {}): ImeCell => ({
  items: 10_000,
  method: "CDP IME composition",
  runs: [
    {
      query: "Smith",
      attribution: true,
      keyToFrameMs: [12, 16, 14, 20, 18, 15, 13],
      longestFrameGapMs: 40,
      tasks: [
        {
          startMs: 300,
          durationMs: 70,
          longestScriptMs: 30,
          zotlit: false,
          scripts: ["event-listener keydown app://obsidian.md/app.js 60 ms"],
        },
      ],
      longTasksMs: [70],
      rows: 20,
      typed: "[@Smith",
      load: 2,
      ...change,
    },
  ],
});

describe("the Query View cells of the phone pass", () => {
  it("gives the median and range of the samples, and counts the samples with no value", () => {
    expect(spread([300, 120, 180])).toBe("180 (120–300)");
    expect(spread([300, null, 180])).toBe("180 (180–300), 1 none");
    expect(spread([null])).toBe("-");
  });

  it("adds the JS heap and the wasm memory of the Worker", () => {
    expect(
      workerPeakMiB({ longestStopMs: 1, heapPeakMiB: 6.5, wasmMiB: 18.2 }),
    ).toBe(24.7);
    expect(
      workerPeakMiB({ longestStopMs: 1, heapPeakMiB: null, wasmMiB: 18 }),
    ).toBeNull();
    expect(workerPeakMiB(null)).toBeNull();
  });

  it("finds no problem in a cell inside each limit", () => {
    expect(cellProblems(cell([run(), run(), run()]))).toEqual([]);
  });

  it("names each run above the interface, Worker stop and Worker floor limits", () => {
    expect(
      cellProblems(
        cell([
          run({ longestBlockMs: 51 }),
          run({
            worker: { longestStopMs: 101, heapPeakMiB: 26, wasmMiB: 6.5 },
          }),
          run({
            worker: { longestStopMs: 1, heapPeakMiB: 10, wasmMiB: 9 },
          }),
          run({ firstRowMs: null }),
          run({
            tasks: [
              {
                startMs: 40,
                durationMs: 120,
                longestScriptMs: 90,
                zotlit: true,
                scripts: ["user-callback render plugin:zotlit 90 ms"],
              },
            ],
          }),
        ]),
      ),
    ).toEqual([
      "Query File, Table at 10000 items, run 4: no row was visible",
      "Query File, Table at 10000 items, run 1: the interface was blocked for 51 ms, above 50 ms",
      "Query File, Table at 10000 items, run 5: a ZotLit task of 120 ms, above 50 ms (user-callback render plugin:zotlit 90 ms)",
      "Query File, Table at 10000 items, run 2: the Worker peaked at 32.5 MiB, above the 32 MiB floor",
      "Query File, Table at 10000 items, run 2: the Worker stopped for 101 ms, above 100 ms",
      "Query File, Table at 10000 items, run 3: the SQLite wasm memory reached 9 MiB, above the 8 MiB ceiling",
    ]);
  });

  it("counts a refused view apart from a view that shows no row", () => {
    const refused = cell([
      run({ firstRowMs: null, rows: 0, refused: ["This read is too large"] }),
      run(),
    ]);
    expect(refusals(refused)).toBe(1);
    expect(cellProblems(refused)).toEqual([]);
  });

  it("checks the p95 of the part of each key that ZotLit owns, from the call of getSuggestions to the return of showSuggestions, against 50 ms", () => {
    expect(
      pickerProblems(picker([80, 90, 100, 105], [20, 30, 40, 45])),
    ).toEqual([]);
    expect(
      pickerProblems(picker([80, 90, 100, 120], [20, 30, 40, 60])),
    ).toEqual([
      "The Citation Suggester at 10000 items: the p95 of the part of each key that ZotLit owns is 60 ms, above 50 ms",
    ]);
    expect(pickerProblems(picker([20, null]))).toEqual([
      "The Citation Suggester at 10000 items: 1 of 2 keys showed no answer in 3 s",
    ]);
  });

  it("writes one row for each surface and for the Citation Suggester, with the harness facts", () => {
    const report: QueryPassReport = {
      phone: "Pixel 7a",
      memory: "Renderer PSS + swap PSS",
      commit: "3be4cbed5",
      profile: "collector",
      firstSyncMs: { 10000: 61000 },
      cells: [
        cell([run(), run({ firstRowMs: 220 }), run({ firstRowMs: 160 })]),
      ],
      pickers: [picker([20, 30, 40, 45])],
      ime: [typing()],
    };
    const markdown = queryMarkdown(report, queryProblems(report));
    expect(markdown).toContain(
      "| Query File, Table (all items by title, limit 100) | 10000 | 3 | 180 (160–220) | 410 (410–410) | 30 (30–30) | - | 24.7 (24.7–24.7) | 6.2 (6.2–6.2) | 40 (40–40) | 0 of 3 | 3.1 (3.1–3.1) |",
    );
    expect(markdown).toContain(
      "| Citation Suggester, each key | 10000 | 1 x 4 keys | p50 30 / p95 45 |",
    );
    expect(markdown).toContain(
      "Phone: Pixel 7a. Commit: 3be4cbed5. Library profile: collector.",
    );
    expect(markdown).toContain("First sync ms: 10000 items 61000");
    expect(markdown).toContain(
      "| CDP IME composition | 10000 | 1 x 7 keys | p50 15 / p95 20 | 40 (40–40) | 0 / 1 | 30 | 2 (2–2) |",
    );
    expect(markdown).toContain("No problem.");
  });

  it("states each Library View cell against the four limits, marks each breach, and puts the Control beside it", () => {
    const recent: QueryCell = {
      surface: "Library View, Recent",
      items: 10_300,
      detail: "from the command to the first row",
      runs: [
        run({ longestBlockMs: 160, firstRowMs: 900 }),
        run({ longestBlockMs: 48, firstRowMs: 700 }),
        run({
          longestBlockMs: 150,
          firstRowMs: 800,
          worker: { longestStopMs: 140, heapPeakMiB: 25, wasmMiB: 8 },
        }),
      ],
    };
    const search: QueryCell = {
      surface: "Library View, search",
      items: 10_300,
      detail: "from the typed word to the first row of its answer",
      runs: [
        run({
          worker: null,
          longestBlockMs: 50,
          query: "Smith",
          matched: 43,
          settledMs: 2900,
        }),
      ],
    };
    const control: QueryCell = {
      surface: CONTROL_SURFACE,
      items: 10_300,
      detail: "an empty note",
      runs: [run({ longestBlockMs: 115 })],
    };
    const report: QueryPassReport = {
      phone: "Pixel 7a",
      memory: "Renderer PSS + swap PSS",
      commit: "3be4cbed5",
      profile: "collector",
      firstSyncMs: {},
      cells: [recent, search, control],
      pickers: [],
      ime: [],
    };
    const markdown = queryMarkdown(report, queryProblems(report));
    expect(markdown).toContain(
      "| Library View, Recent (from the command to the first row) | 10300 | 3 | 800 (700–900) | 410 (410–410) | 150 (48–160) | - | 24.7 (24.7–33) | 6.2 (6.2–8) | 40 (40–140) | 0 of 3 | 3.1 (3.1–3.1) |",
    );
    expect(markdown).toContain(
      "| Against the limits | Items | Worker peak MiB (floor 32) | SQLite wasm MiB (ceiling 8) | Longest Worker stop ms (limit 100) | Longest interface block ms (limit 50) | Control: longest interface block ms | Control: longest Worker stop ms |",
    );
    expect(markdown).toContain(
      "| Library View, Recent | 10300 | 24.7 (24.7–33) **BREACH** in 1 of 3 | 6.2 (6.2–8) inside | 40 (40–140) **BREACH** in 1 of 3 | 150 (48–160) **BREACH** in 2 of 3 | 115 (115–115) | 40 (40–40) |",
    );
    expect(markdown).toContain(
      "| Library View, search | 10300 | not measured | not measured | not measured | 50 (50–50) inside | 115 (115–115) | 40 (40–40) |",
    );
    expect(markdown).toContain(
      'Library View, search at 10300 items: "Smith" with 43 matches. Before the search, the reads of Recent ended by 2900 (2900–2900) ms after the command.',
    );
    expect(markdown).toContain(
      "- Library View, Recent at 10300 items, run 3: the Worker stopped for 140 ms, above 100 ms",
    );
  });

  it("splits each key of the Citation Suggester into its parts, beside the Control suggester", () => {
    const split = (waitMs: number, answerMs: number, drawMs: number) => ({
      waitMs,
      triggerMs: 0.2,
      callMs: waitMs,
      answerMs,
      drawMs,
      ownMs: answerMs + drawMs,
      shownMs: waitMs + answerMs + drawMs,
    });
    const cell = picker([90, 110]);
    const report: QueryPassReport = {
      phone: "Pixel 7a",
      memory: "Renderer PSS + swap PSS",
      commit: "3be4cbed5",
      profile: "collector",
      firstSyncMs: {},
      cells: [],
      pickers: [
        {
          ...cell,
          runs: cell.runs.map((run) => ({
            ...run,
            answers: run.answers.map((answer) => ({
              ...answer,
              splits: [split(52, 30, 8), split(60, 40, 10)],
              pickReadMs: 35,
            })),
            control: [
              {
                q: "Smith",
                openMs: 60,
                keys: [55, 61],
                splits: [split(52, 0, 3), split(58, 0, 3)],
                rows: 50,
              },
            ],
          })),
        },
      ],
      ime: [],
    };
    const markdown = queryMarkdown(report, []);
    expect(markdown).toContain(
      "| Citation Suggester | 10000 | p50 52 / p95 60 | p50 0.2 / p95 0.2 | p50 30 / p95 40 | p50 8 / p95 10 | p50 38 / p95 50 | p50 90 / p95 110 | p50 35 / p95 35 |",
    );
    expect(markdown).toContain(
      "| Control: a suggester that answers at once | 10000 | p50 52 / p95 58 | p50 0.2 / p95 0.2 | p50 0 / p95 0 | p50 3 / p95 3 | p50 3 / p95 3 | p50 55 / p95 61 | - |",
    );
  });

  it("writes the scoped search of one Library and names each run with a Worker stop above 100 ms", () => {
    const scoped: ScopedCell = {
      items: 103_000,
      libraryID: 3,
      libraryItems: 3000,
      runs: [
        {
          answers: [
            { q: "a", ms: 120, hits: 20 },
            { q: "s", ms: 90, hits: 20 },
          ],
          worker: { longestStopMs: 80, heapPeakMiB: 20, wasmMiB: 8 },
          load: 3,
        },
        {
          answers: [{ q: "a", ms: 300, hits: 20 }],
          worker: { longestStopMs: 130, heapPeakMiB: 20, wasmMiB: 8 },
          load: 3,
        },
      ],
    };
    expect(scopedProblems(scoped)).toEqual([
      "The search of Library 3 alone at 103000 items, run 2: the Worker stopped for 130 ms, above 100 ms",
    ]);
    const report: QueryPassReport = {
      phone: "Pixel 7a",
      memory: "Renderer PSS + swap PSS",
      commit: "3be4cbed5",
      profile: "large",
      firstSyncMs: {},
      cells: [],
      pickers: [],
      ime: [],
      scoped: [scoped],
    };
    const markdown = queryMarkdown(report, queryProblems(report));
    expect(markdown).toContain(
      "| Search of Library 3 alone (3000 items), a short prefix | 103000 | 2 runs, 3 queries | p50 120 / max 300 | 80 (80–130) | 3 (3–3) |",
    );
    expect(markdown).toContain(scopedProblems(scoped)[0]);
  });

  it("fails the typing on a script over 50 ms in a frame, or on a frame gap where no script is named", () => {
    expect(imeProblems(typing())).toEqual([]);
    expect(
      imeProblems(
        typing({
          tasks: [
            {
              startMs: 300,
              durationMs: 80,
              longestScriptMs: 72,
              zotlit: true,
              scripts: ["user-callback search plugin:zotlit 72 ms"],
            },
          ],
        }),
      ),
    ).toEqual([
      "The typing in the Citation Suggester at 10000 items, run 1: a script of 72 ms on the keystroke path, above 50 ms (user-callback search plugin:zotlit 72 ms)",
    ]);
    expect(
      imeProblems(
        typing({ attribution: false, tasks: [], longestFrameGapMs: 90 }),
      ),
    ).toEqual([
      "The typing in the Citation Suggester at 10000 items, run 1: a frame gap of 90 ms, above 50 ms (this phone gives no script attribution)",
    ]);
    expect(
      imeProblems(typing({ typed: "[@Smi", keyToFrameMs: [12, null] })),
    ).toEqual([
      'The typing in the Citation Suggester at 10000 items, run 1: the note shows "[@Smi", not the typed query',
      "The typing in the Citation Suggester at 10000 items, run 1: 1 keys had no next frame",
    ]);
  });
});

describe("the progress of the phone pass", () => {
  it("prints one plain line for each sample", () => {
    expect(
      sampleLine({ surface: "Recent", items: 6936, sample: 2 }, run()),
    ).toBe(
      "Recent at 6936 items, run 2: first row 180 ms, longest block 30 ms",
    );
    expect(
      sampleLine(
        { surface: "Search", items: 6936, sample: 1 },
        run({ firstRowMs: null, refused: ["Too many items", "Busy"] }),
      ),
    ).toBe(
      "Search at 6936 items, run 1: no first row, longest block 30 ms, refused: Too many items; Busy",
    );
  });
});

describe("the PHONE_CELLS value of the phone pass", () => {
  it("runs every cell when the value is not set", () => {
    expect(phoneCells(undefined)).toBeUndefined();
    expect(phoneCells("")).toBeUndefined();
  });

  it("takes each known value", () => {
    expect(phoneCells("suggester")).toBe("suggester");
    expect(phoneCells("library")).toBe("library");
  });

  it("stops on an unknown value and lists the known ones", () => {
    expect(() => phoneCells("libary")).toThrow(
      'PHONE_CELLS is "libary": set it to suggester or library, or unset it to run every cell',
    );
  });
});
