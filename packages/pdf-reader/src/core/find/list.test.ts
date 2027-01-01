import type { HitGroup } from "#/core/find/chapters.ts";
import type { ListChoices, ListRow, OfferedGroup } from "#/core/find/list.ts";
import { expect, it } from "vitest";

import { NO_CHOICES, rowsOf } from "#/core/find/list.ts";

const group = (
  id: string,
  { first, count }: Pick<HitGroup, "first" | "count">,
): HitGroup => ({
  id,
  kind: "chapter",
  title: id,
  pageIndex: 0,
  isReferences: id === "references",
  first,
  count,
});

const offered = (id: string, isLate: boolean): OfferedGroup => ({
  id,
  name: id,
  isLate,
  rows: [
    {
      id: "1",
      label: "Comment",
      text: "sand",
      matches: [[0, 4]],
      color: null,
      target: { pageIndex: 0, rects: [[0, 0, 1, 1]] },
    },
  ],
});

function list(
  groups: readonly HitGroup[],
  {
    at = null,
    choices = NO_CHOICES,
    allFolded = false,
    offers = [],
  }: {
    readonly at?: number | null;
    readonly choices?: ListChoices;
    readonly allFolded?: boolean;
    readonly offers?: readonly OfferedGroup[];
  } = {},
): readonly ListRow[] {
  return rowsOf({ groups, offered: offers, at }, choices, { allFolded });
}

const heads = (rows: readonly ListRow[]) =>
  rows.flatMap((row) =>
    row.kind === "group" ? [`${row.id} ${row.isOpen ? "open" : "folded"}`] : [],
  );

const hitsIn = (rows: readonly ListRow[]) =>
  rows.flatMap((row) => (row.kind === "hit" ? [row.index] : []));

it("folds the references, and each group on request", () => {
  const groups = [
    group("a", { first: 0, count: 2 }),
    group("references", { first: 2, count: 1 }),
  ];
  expect(heads(list(groups))).toEqual(["a open", "references folded"]);
  expect(heads(list(groups, { allFolded: true }))).toEqual([
    "a folded",
    "references folded",
  ]);
  expect(
    heads(
      list(groups, {
        allFolded: true,
        choices: { ...NO_CHOICES, open: new Map([["a", true]]) },
      }),
    ),
  ).toEqual(["a open", "references folded"]);
});

it("opens the group of the current hit", () => {
  const groups = [
    group("a", { first: 0, count: 2 }),
    group("references", { first: 2, count: 1 }),
  ];
  expect(heads(list(groups, { at: 2, allFolded: true }))).toEqual([
    "a folded",
    "references open",
  ]);
});

it("shows 50 rows of a group at a time", () => {
  const groups = [group("a", { first: 0, count: 120 })];
  const first = list(groups);
  expect(hitsIn(first)).toHaveLength(50);
  const more = first.at(-1)!;
  if (more.kind !== "more") throw new Error("The list has no row for more");
  expect(more.count).toBe(50);
  const next = list(groups, {
    choices: { ...NO_CHOICES, shown: new Map([["a", more.shown]]) },
  });
  expect(hitsIn(next)).toHaveLength(100);
  expect(next.at(-1)).toMatchObject({ kind: "more", count: 20 });
});

it("shows the rows around a hit that a step reached far down", () => {
  const rows = list([group("a", { first: 0, count: 500 })], { at: 270 });
  expect(hitsIn(rows)[0]).toBe(250);
  expect(hitsIn(rows)).toHaveLength(50);
  expect(rows[1]).toMatchObject({ kind: "earlier", shown: [200, 300] });
});

it("folds the groups after many rows, so that their names stay near", () => {
  const groups = Array.from({ length: 6 }, (_, at) =>
    group(`g${at}`, { first: at * 60, count: 60 }),
  );
  expect(heads(list(groups))).toEqual([
    "g0 open",
    "g1 open",
    "g2 open",
    "g3 open",
    "g4 folded",
    "g5 folded",
  ]);
});

it("puts what an extension found first, and folds it when it comes late", () => {
  const groups = [group("a", { first: 0, count: 1 })];
  expect(
    heads(
      list(groups, {
        offers: [
          offered("notes", false),
          offered("late", true),
          { ...offered("empty", false), rows: [] },
        ],
      }),
    ),
  ).toEqual(["notes open", "late folded", "a open"]);
});
