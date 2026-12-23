import { expect, it } from "vitest";

import type {
  ConditionGroup,
  ExpressionCondition,
  LabelledRow,
  MatchVocabulary,
} from "./match.draft.ts";
import {
  fitsVocabulary,
  fromFilter,
  moveAt,
  removeAt,
  storedFilter,
} from "./match.draft.ts";

type Tree = ConditionGroup<ExpressionCondition>;

const row = (text: string): ExpressionCondition => ({
  kind: "expression",
  text,
});

const tree: Tree = {
  kind: "group",
  match: "all",
  conditions: [
    row("A"),
    row("B"),
    row("C"),
    { kind: "group", match: "any", conditions: [row("X"), row("Y")] },
  ],
};

function shape(group: Tree): unknown[] {
  return group.conditions.map((node) =>
    node.kind === "group" ? shape(node) : node.text,
  );
}

it("moves a row down its own group, counting places without the row", () => {
  expect(shape(moveAt(tree, [0], { group: [], index: 2 }))).toEqual([
    "B",
    "C",
    "A",
    ["X", "Y"],
  ]);
});

it("moves a row into a later group, whose place shifts once the row leaves", () => {
  expect(shape(moveAt(tree, [0], { group: [3], index: 1 }))).toEqual([
    "B",
    "C",
    ["X", "A", "Y"],
  ]);
});

it("moves a row out of a nested group to its parent", () => {
  expect(shape(moveAt(tree, [3, 1], { group: [], index: 0 }))).toEqual([
    "Y",
    "A",
    "B",
    "C",
    ["X"],
  ]);
});

it("moves a whole group, keeping its rows and match", () => {
  const next = moveAt(tree, [3], { group: [], index: 0 });
  expect(shape(next)).toEqual([["X", "Y"], "A", "B", "C"]);
  expect(next.conditions[0]).toMatchObject({ kind: "group", match: "any" });
});

it("keeps a group that the move empties, as removing its last row does", () => {
  const next = moveAt(moveAt(tree, [3, 0], { group: [], index: 0 }), [4, 0], {
    group: [],
    index: 0,
  });
  expect(shape(next)).toEqual(["Y", "X", "A", "B", "C", []]);
});

it("places a row at the end when the index is past the last place", () => {
  expect(shape(moveAt(tree, [0], { group: [3], index: 99 }))).toEqual([
    "B",
    "C",
    ["X", "Y", "A"],
  ]);
});

it("answers the same tree for a move to the row's own place", () => {
  expect(moveAt(tree, [1], { group: [], index: 1 })).toBe(tree);
});

it("answers the same tree for a group moved into itself or its descendants", () => {
  const nested: Tree = {
    kind: "group",
    match: "all",
    conditions: [
      {
        kind: "group",
        match: "any",
        conditions: [
          row("X"),
          { kind: "group", match: "all", conditions: [row("Z")] },
        ],
      },
    ],
  };
  expect(moveAt(nested, [0], { group: [0], index: 0 })).toBe(nested);
  expect(moveAt(nested, [0], { group: [0, 1], index: 0 })).toBe(nested);
});

it("answers the same tree when either path names no node", () => {
  expect(moveAt(tree, [9], { group: [], index: 0 })).toBe(tree);
  expect(moveAt(tree, [0], { group: [1], index: 0 })).toBe(tree);
  expect(moveAt(tree, [0], { group: [7], index: 0 })).toBe(tree);
});

interface Field extends LabelledRow {
  value: string;
}

const fields = (prefix: string): MatchVocabulary<Field> => ({
  newKind: `${prefix}color`,
  kinds: [`${prefix}color`, `${prefix}tag`].map((kind) => ({
    kind,
    label: kind,
    fresh: () => ({ kind, value: "" }),
    parse: (text) => {
      const [path, value] = text.split(" == ");
      return path === kind && value ? { kind, value } : null;
    },
    format: (row) => (row.value === "" ? null : `${kind} == ${row.value}`),
    renderValue: () => null,
  })),
});

const vocabulary: MatchVocabulary<Field> = {
  ...fields(""),
  annotation: fields("value."),
};

const ONE = "annotations.filter(value.color == 1 && value.x).length > 0";

it("reads the expression of one annotation as a group, and stores the same expression at the place of the group", () => {
  const filter = { and: ["color == 1", { or: [ONE, "color == 2"] }] };
  const root = fromFilter(filter, vocabulary);
  expect(root.conditions[1]).toEqual({
    kind: "group",
    match: "any",
    conditions: [
      {
        kind: "group",
        match: "annotation",
        conditions: [
          { kind: "value.color", value: "1" },
          { kind: "expression", text: "value.x" },
        ],
      },
      { kind: "color", value: "2" },
    ],
  });
  expect(fitsVocabulary(root, vocabulary)).toBe(true);
  const stored = storedFilter(root, vocabulary);
  expect(stored.filter).toEqual(filter);
  expect(stored.places.get("1.0")).toEqual([1, 0]);
  expect(storedFilter(removeAt(root, [1, 0, 1]), vocabulary).filter).toEqual({
    and: [
      "color == 1",
      {
        or: ["annotations.filter(value.color == 1).length > 0", "color == 2"],
      },
    ],
  });
});

it("reads a filter that is one annotation expression as a group inside the root", () => {
  expect(fromFilter(ONE, vocabulary)).toMatchObject({
    match: "all",
    conditions: [{ match: "annotation" }],
  });
});

it("keeps the expression as code where the vocabulary has no annotation group", () => {
  expect(fromFilter({ and: [ONE] }, fields("")).conditions).toEqual([
    { kind: "expression", text: ONE },
  ]);
});

it("moves a row inside a group about one annotation, and not into or out of it", () => {
  const root = fromFilter({ and: ["color == 1", ONE] }, vocabulary);
  expect(moveAt(root, [0], { group: [1], index: 0 })).toBe(root);
  expect(moveAt(root, [1, 0], { group: [], index: 0 })).toBe(root);
  expect(
    storedFilter(moveAt(root, [1, 0], { group: [1], index: 1 }), vocabulary)
      .filter,
  ).toEqual({
    and: [
      "color == 1",
      "annotations.filter(value.x && value.color == 1).length > 0",
    ],
  });
});
