import { expect, it } from "vitest";

import type { ChooserMatcher, ChooserRow } from "./chooser-logic.ts";
import {
  activatedRow,
  changedLevel,
  chooserItemKey,
  chooserLayout,
  chooserRowKey,
  clampedHighlight,
  leftPage,
  movedHighlight,
  openedPage,
  openingLevels,
  publishedRows,
  rehomedHighlight,
  toggledValues,
  topLevel,
} from "./chooser-logic.ts";

const ROWS: ChooserRow[] = [
  { value: "method", label: "method" },
  { value: "theory", label: "theory" },
  { value: "review", label: "review" },
  { value: "draft", label: "draft" },
];

const SCORES = new Map([
  ["method", -3],
  ["theory", -2],
  ["review", -1],
]);

const scoresAgainstSourceOrder: ChooserMatcher = (text) => {
  const score = SCORES.get(text);
  return score === undefined ? null : { score };
};

const labelsOf = (rows: readonly ChooserRow[]) => rows.map((row) => row.label);

it("finds a row by a Search Term, which its label does not show", () => {
  const rows: ChooserRow[] = [
    { value: "a", label: "Publication", searchTerms: ["journal name"] },
    { value: "b", label: "Publisher", searchTerms: ["press"] },
  ];
  const noLabel: ChooserMatcher = () => null;
  const groups = [{ items: rows }];
  expect(labelsOf(chooserLayout(groups, noLabel, "journal").rows)).toEqual([
    "Publication",
  ]);
  expect(chooserLayout(groups, noLabel, "ournal").empty).toBe(true);
});

const CLEAR: ChooserRow = {
  id: "clear",
  label: "Clear selected tags",
  action: () => {},
};
const TAGS_ONLY = [{ label: "Tags", items: ROWS }];
const GROUPS = [{ label: "Tags", items: ROWS }, { items: [CLEAR] }];

const clearOnly: ChooserMatcher = (text) =>
  text === CLEAR.label ? { score: -1 } : null;

it("keeps matching rows in source order, not in score order", () => {
  expect(
    labelsOf(chooserLayout(TAGS_ONLY, scoresAgainstSourceOrder).rows),
  ).toEqual(["method", "theory", "review"]);
});

it("draws the groups in the order they were given", () => {
  const { sections } = chooserLayout(GROUPS, null);
  expect(sections.map((section) => section.label)).toEqual(["Tags", undefined]);
  expect(sections.map((section) => section.groupIndex)).toEqual([0, 1]);
  expect(sections.map((section) => labelsOf(section.rows))).toEqual([
    ["method", "theory", "review", "draft"],
    ["Clear selected tags"],
  ]);
});

it("walks every group's rows as one sequence", () => {
  expect(labelsOf(chooserLayout(GROUPS, null).rows)).toEqual([
    "method",
    "theory",
    "review",
    "draft",
    "Clear selected tags",
  ]);
});

it("leaves an action row standing whatever the query matches", () => {
  const narrowed = chooserLayout(GROUPS, scoresAgainstSourceOrder);
  expect(labelsOf(narrowed.rows)).toEqual([
    "method",
    "theory",
    "review",
    "Clear selected tags",
  ]);
  expect(narrowed.empty).toBe(false);

  const onlyTheAction = chooserLayout(GROUPS, clearOnly);
  expect(labelsOf(onlyTheAction.rows)).toEqual(["Clear selected tags"]);
  expect(onlyTheAction.empty).toBe(true);
});

it("reports an empty query result while the action row still stands", () => {
  const nothing = chooserLayout(GROUPS, () => null);
  expect(nothing.sections.map((section) => section.groupIndex)).toEqual([1]);
  expect(labelsOf(nothing.rows)).toEqual(["Clear selected tags"]);
  expect(nothing.empty).toBe(true);
});

it("runs the action a row carries instead of ticking it", () => {
  const ran: string[] = [];
  const close = () => ran.push("closed");
  const activation = activatedRow(
    {
      ...CLEAR,
      action: (shut) => {
        ran.push("ran");
        shut();
      },
    },
    ["method"],
  );
  expect(activation.kind).toBe("action");
  if (activation.kind === "action") activation.run(close);
  expect(ran).toEqual(["ran", "closed"]);
});

it("ticks a row that carries no action", () => {
  expect(activatedRow(ROWS[1], ["method"])).toEqual({
    kind: "select",
    values: ["method", "theory"],
  });
});

it("activates neither a disabled row nor a row that is not there", () => {
  expect(activatedRow({ ...CLEAR, disabled: true }, [])).toEqual({
    kind: "ignored",
  });
  expect(
    activatedRow({ value: "method", label: "method", disabled: true }, []),
  ).toEqual({ kind: "ignored" });
  expect(activatedRow(undefined, [])).toEqual({ kind: "ignored" });
});

it("appends a value the selection does not hold", () => {
  expect(toggledValues(["theory"], "draft")).toEqual(["theory", "draft"]);
});

it("drops a value the selection already holds, keeping the rest in order", () => {
  expect(toggledValues(["method", "theory", "review"], "theory")).toEqual([
    "method",
    "review",
  ]);
});

const LIST = { count: 6, pageSize: 2 };

it("steps the highlight one row at a time", () => {
  expect(movedHighlight(2, "next", LIST)).toBe(3);
  expect(movedHighlight(2, "previous", LIST)).toBe(1);
});

it("wraps a single step at both ends of the list", () => {
  expect(movedHighlight(5, "next", LIST)).toBe(0);
  expect(movedHighlight(0, "previous", LIST)).toBe(5);
});

it("steps a page at a time and stops at the end rather than wrapping", () => {
  expect(movedHighlight(1, "page-down", LIST)).toBe(3);
  expect(movedHighlight(4, "page-down", LIST)).toBe(5);
  expect(movedHighlight(5, "page-down", LIST)).toBe(5);
  expect(movedHighlight(4, "page-up", LIST)).toBe(2);
  expect(movedHighlight(1, "page-up", LIST)).toBe(0);
  expect(movedHighlight(0, "page-up", LIST)).toBe(0);
});

it("takes a page of at least one row when nothing measurable fits", () => {
  expect(movedHighlight(2, "page-down", { count: 6, pageSize: 0 })).toBe(3);
});

it("jumps to the first and the last row", () => {
  expect(movedHighlight(3, "first", LIST)).toBe(0);
  expect(movedHighlight(3, "last", LIST)).toBe(5);
});

it("highlights no row while the list is empty", () => {
  const empty = { count: 0, pageSize: 2 };
  expect(movedHighlight(0, "next", empty)).toBe(-1);
  expect(movedHighlight(0, "last", empty)).toBe(-1);
  expect(clampedHighlight(0, 0)).toBe(-1);
});

it("steps onto an end of the list when nothing is highlighted yet", () => {
  expect(movedHighlight(-1, "next", LIST)).toBe(0);
  expect(movedHighlight(-1, "previous", LIST)).toBe(5);
  expect(movedHighlight(-1, "page-down", LIST)).toBe(0);
  expect(movedHighlight(-1, "last", LIST)).toBe(5);
});

it("brings a highlight past the end of a shrunken list back to its last row", () => {
  expect(clampedHighlight(9, 3)).toBe(2);
  expect(movedHighlight(9, "next", { count: 3, pageSize: 2 })).toBe(0);
});

it("keeps the highlight on its own row when the list is rebuilt around it", () => {
  expect(rehomedHighlight(chooserItemKey("review"), ROWS)).toBe(2);
});

it("keeps the highlight on an action when the rebuilt list contains an item with its key as a value", () => {
  const rows = [{ value: "action:clear", label: "Tagged item" }, { ...CLEAR }];
  expect(rehomedHighlight(chooserRowKey(CLEAR), rows)).toBe(1);
});

it("takes the highlight back to the first row when its row is gone", () => {
  expect(rehomedHighlight(chooserItemKey("review"), ROWS.slice(0, 2))).toBe(0);
});

it("highlights no row when the rebuilt list is empty", () => {
  expect(rehomedHighlight(chooserItemKey("review"), [])).toBe(-1);
});

it("highlights no row of the list on a page that opens, and Back returns to the row that opened it", () => {
  const root = publishedRows(
    openingLevels({ page: null, query: "" }, { pagesOnly: false }),
    ROWS,
  );
  const page = publishedRows(
    openedPage(changedLevel(root, { highlight: 2 }), "tags"),
    [CLEAR, { value: "tag", label: "tag" }],
  );
  expect(topLevel(page).highlight).toBe(-1);

  const returned = publishedRows(leftPage(page)!, ROWS);
  expect(topLevel(returned).highlight).toBe(2);
});

it("leaves no empty list behind the page of a chooser that has only pages", () => {
  const start = { page: "title", query: "" };
  expect(leftPage(openingLevels(start, { pagesOnly: true }))).toBeNull();
  expect(
    topLevel(leftPage(openingLevels(start, { pagesOnly: false }))!).page,
  ).toBeNull();
});
