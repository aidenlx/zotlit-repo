import type { DisplayRow } from "#/core/state/display.ts";
import type { ReaderIntent, ReaderState } from "#/core/types.ts";
import { describe, expect, it } from "vitest";

import { englishT } from "#/core/english.ts";
import { initialReaderState } from "#/core/state/atoms.ts";
import { displayRows } from "#/core/state/display.ts";
import { MAX_ZOOM, MIN_ZOOM } from "#/core/state/zoom.ts";

function rowsAt(
  change: Partial<ReaderState> = {},
  more: Partial<Parameters<typeof displayRows>[0]> = {},
): readonly DisplayRow[] {
  return displayRows({
    state: { ...initialReaderState, status: "ready", ...change },
    form: "wide",
    settings: [],
    host: { t: englishT },
    set: () => {},
    ...more,
  });
}

const ids = (rows: readonly DisplayRow[]) =>
  rows.map((row) => (row.kind === "zoom" ? row.kind : row.id));

const optionsOf = (rows: readonly DisplayRow[]) =>
  rows.flatMap((row) => (row.kind === "choice" ? row.options : []));

describe("displayRows", () => {
  it("explains a missing pair of columns and enables the fit when a pair is nearby", () => {
    const choices: (ReaderIntent | "explained")[] = [];
    for (const available of [false, true]) {
      const rows = rowsAt(
        {},
        {
          form: "phone",
          columns: { available, explain: () => choices.push("explained") },
          set: (intent) => choices.push(intent),
        },
      );
      const option = optionsOf(rows).find(({ id }) => id === "column")!;
      expect(option.unavailable).toBe(!available);
      option.choose();
    }
    expect(choices).toEqual(["explained", { zoom: "column" }]);
  });

  it.each([
    { form: "wide", pages: ["pages"] },
    { form: "side", pages: ["pages"] },
    { form: "narrow", pages: [] },
    { form: "phone", pages: [] },
  ] as const)(
    "offers two pages beside each other only where they fit: $form",
    ({ form, pages }) => {
      expect(ids(rowsAt({}, { form }))).toEqual([
        "zoom",
        "fit",
        ...pages,
        "themed",
      ]);
    },
  );

  it.each(["narrow", "phone"] as const)(
    "keeps the way back to one page while two pages stand: %s",
    (form) => {
      expect(ids(rowsAt({ spread: "odd" }, { form }))).toContain("pages");
    },
  );

  it("offers page labels for a file that has them, then what each extension gives", () => {
    const seen: boolean[] = [];
    const offer = (contributionId: number, name: string) => ({
      contributionId,
      extension: name,
      order: 0,
      value: [
        {
          id: "marks",
          name,
          value: true,
          set: (value: boolean) => void seen.push(value),
        },
      ],
    });
    const rows = rowsAt(
      { hasPageLabels: true },
      { settings: [offer(1, "First"), offer(2, "Second")] },
    );
    expect(ids(rows).slice(-4)).toEqual([
      "themed",
      "page-labels",
      "1:marks",
      "2:marks",
    ]);
    const last = rows.at(-1);
    if (last?.kind === "toggle") last.set(false);
    expect(seen).toEqual([false]);
  });

  it.each([
    { state: { scale: 1 }, canZoomOut: true, canZoomIn: true, percent: 100 },
    {
      state: { scale: MIN_ZOOM },
      canZoomOut: false,
      canZoomIn: true,
      percent: 10,
    },
    {
      state: { scale: MAX_ZOOM },
      canZoomOut: true,
      canZoomIn: false,
      percent: 1000,
    },
    {
      state: { scale: 1, status: "loading" },
      canZoomOut: false,
      canZoomIn: false,
      percent: 100,
    },
  ] as const)(
    "steps the zoom up to its limits: $state",
    ({ state, ...zoom }) => {
      expect(rowsAt(state)[0]).toEqual({ kind: "zoom", ...zoom });
    },
  );

  it("marks the fit and the pages that stand, and no fit for a zoom of the user", () => {
    const checked = (change: Partial<ReaderState>) =>
      optionsOf(rowsAt(change))
        .filter((option) => option.checked)
        .map(({ id }) => id);
    expect(checked({ zoom: "page-fit", spread: "odd" })).toEqual([
      "page-fit",
      "odd",
    ]);
    expect(checked({ zoom: 1.3, spread: "none" })).toEqual(["none"]);
  });

  it("asks the reader for what each choice says", () => {
    const asked: ReaderIntent[] = [];
    const rows = rowsAt(
      { hasPageLabels: true },
      { set: (intent) => void asked.push(intent) },
    );
    for (const { choose } of optionsOf(rows)) choose();
    for (const row of rows) if (row.kind === "toggle") row.set(false);
    expect(asked).toEqual([
      { zoom: "page-width" },
      { zoom: "page-fit" },
      { zoom: "page-height" },
      { spread: "none" },
      { spread: "odd" },
      { spread: "even" },
      { themed: false },
      { showPageLabels: false },
    ]);
  });
});
