import type { ContentsRow } from "#/core/shell/contents-rows.ts";

type TreeMove =
  | { readonly kind: "go"; readonly row: number }
  | { readonly kind: "fold" | "unfold" };

/** The arrow keys of a tree. They move from row to row, and only Enter or a press goes to the place in the paper. */
export function treeMove(
  rows: readonly (Pick<ContentsRow, "open"> & { readonly level: number })[],
  { at, key, rtl }: { at: number; key: string; rtl: boolean },
): TreeMove | null {
  const row = rows[at];
  if (!row) return null;
  const go = (to: number): TreeMove | null =>
    to in rows ? { kind: "go", row: to } : null;
  switch (key) {
    case "ArrowDown":
      return go(at + 1);
    case "ArrowUp":
      return go(at - 1);
    case "Home":
      return go(0);
    case "End":
      return go(rows.length - 1);
    case rtl ? "ArrowLeft" : "ArrowRight":
      if (row.open === null) return null;
      return row.open ? go(at + 1) : { kind: "unfold" };
    case rtl ? "ArrowRight" : "ArrowLeft":
      if (row.open) return { kind: "fold" };
      return go(
        rows.findLastIndex((one, i) => i < at && one.level < row.level),
      );
    default:
      return null;
  }
}

/** The arrow keys of a grid of `count` cells. */
export function gridMove(
  count: number,
  {
    at,
    columns,
    key,
    rtl,
  }: { at: number; columns: number; key: string; rtl: boolean },
): number | null {
  const steps: Partial<Record<string, number>> = {
    ArrowDown: at + columns,
    ArrowUp: at - columns,
    [rtl ? "ArrowLeft" : "ArrowRight"]: at + 1,
    [rtl ? "ArrowRight" : "ArrowLeft"]: at - 1,
    Home: 0,
    End: count - 1,
  };
  const to = steps[key];
  return to !== undefined && to >= 0 && to < count ? to : null;
}
