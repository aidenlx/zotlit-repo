import { expect, it } from "vitest";

import { gridMove, treeMove } from "#/core/shell/list-keys.ts";

const rows = [
  { level: 0, fold: "none" },
  { level: 0, fold: "open" },
  { level: 1, fold: "folded" },
  { level: 1, fold: "none" },
] as const;
const tree = (at: number, key: string, rtl = false) =>
  treeMove(rows, { at, key, rtl });

it("moves from row to row, and stops at the ends", () => {
  expect(tree(0, "ArrowDown")).toEqual({ kind: "go", row: 1 });
  expect(tree(3, "ArrowDown")).toBeNull();
  expect(tree(0, "ArrowUp")).toBeNull();
  expect(tree(2, "Home")).toEqual({ kind: "go", row: 0 });
  expect(tree(0, "End")).toEqual({ kind: "go", row: 3 });
});

it("unfolds and then goes in, folds and then goes out", () => {
  expect(tree(2, "ArrowRight")).toEqual({ kind: "unfold" });
  expect(tree(1, "ArrowRight")).toEqual({ kind: "go", row: 2 });
  expect(tree(0, "ArrowRight")).toBeNull();
  expect(tree(1, "ArrowLeft")).toEqual({ kind: "fold" });
  expect(tree(3, "ArrowLeft")).toEqual({ kind: "go", row: 1 });
  expect(tree(0, "ArrowLeft")).toBeNull();
  expect(tree(2, "ArrowLeft", true)).toEqual({ kind: "unfold" });
  expect(tree(1, "ArrowRight", true)).toEqual({ kind: "fold" });
});

it("moves in a grid by its columns", () => {
  const grid = (at: number, key: string, rtl = false) =>
    gridMove(7, { at, columns: 3, key, rtl });
  expect(grid(1, "ArrowDown")).toBe(4);
  expect(grid(4, "ArrowUp")).toBe(1);
  expect(grid(5, "ArrowDown")).toBeNull();
  expect(grid(2, "ArrowRight")).toBe(3);
  expect(grid(2, "ArrowRight", true)).toBe(1);
  expect(grid(0, "ArrowLeft")).toBeNull();
  expect(grid(3, "End")).toBe(6);
  expect(grid(3, "a")).toBeNull();
});
