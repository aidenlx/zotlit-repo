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
  imeProblems,
  pickerProblems,
  queryMarkdown,
  queryProblems,
  refusals,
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

const picker = (keys: readonly (number | null)[]): PickerCell => ({
  items: 10_000,
  runs: [
    {
      readyMs: 4000,
      answers: [{ q: "Smith", openMs: 90, keys, rows: 20 }],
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

  it("checks the p95 answer of each key of the Citation Suggester against 50 ms", () => {
    expect(pickerProblems(picker([20, 30, 40, 45]))).toEqual([]);
    expect(pickerProblems(picker([20, 30, 40, 60]))).toEqual([
      "The Citation Suggester at 10000 items: the p95 answer for each key is 60 ms, above 50 ms",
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
