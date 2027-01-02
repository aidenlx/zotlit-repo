import type { SurfaceKind } from "#/core/types.ts";
import { expect, it } from "vitest";

import {
  chapterAt,
  chapterEntries,
  hasSideLine,
  pagePart,
  progressOf,
} from "#/core/shell/progress.ts";

const partsOf = (kind: SurfaceKind, touchScreen: boolean) =>
  (["rail", "bar"] as const).map((edge) =>
    pagePart({ kind, touchScreen, edge }),
  );
const clientLinesOf = (kind: SurfaceKind) => [
  hasSideLine({ kind, touchScreen: false, edge: "rail" }),
  hasSideLine({ kind, touchScreen: false, edge: "bar" }),
  hasSideLine({ kind, touchScreen: true, edge: "rail" }),
];

it("puts the page on the line at the foot of a touch screen, and else on a card or in the bar", () => {
  for (const kind of ["view", "embed", "canvas"] as const) {
    expect(partsOf(kind, false)).toEqual(["card", "bar"]);
    expect(partsOf(kind, true)).toEqual(["foot", "foot"]);
  }
  expect(partsOf("hover", true)).toEqual(["card", "bar"]);
});

it("has a side line only beside the rail of a view with no touch screen", () => {
  expect(clientLinesOf("view")).toEqual([true, false, false]);
  for (const kind of ["embed", "canvas", "hover"] as const)
    expect(clientLinesOf(kind)).toEqual([false, false, false]);
});

it("shows no page where the shell has no edge", () => {
  const kinds: readonly SurfaceKind[] = ["static", "hover"];
  for (const kind of kinds)
    expect(pagePart({ kind, touchScreen: true, edge: null })).toBeNull();
});

it("goes from 0 to 1 over what the paper can scroll, and stays at 0 when all of it shows", () => {
  const at = (top: number) => progressOf({ top, shown: 200, total: 1000 });
  expect([-30, 0, 400, 800, 830].map(at)).toEqual([0, 0, 0.5, 1, 1]);
  expect(progressOf({ top: 0, shown: 200, total: 150 })).toBe(0);
});

const entry = (title: string, items: readonly Entry[] = []): Entry => ({
  title,
  items,
});
interface Entry {
  readonly title: string;
  readonly items: readonly Entry[];
}

it("takes the top level of the outline as the chapters, and looks through a single entry over them", () => {
  const chapters = [entry("Methods", [entry("Data")]), entry("Results")];
  const titles = (items: readonly Entry[]) =>
    chapterEntries(items).map(({ title }) => title);
  expect(titles(chapters)).toEqual(["Methods", "Results"]);
  expect(titles([entry("The paper", chapters)])).toEqual([
    "Methods",
    "Results",
  ]);
  expect(titles([entry("The paper")])).toEqual(["The paper"]);
  expect(titles([])).toEqual([]);
});

it("is in a chapter from its start on, and in none before the first", () => {
  const starts = [0.1, 0.5, 0.5, 0.9];
  expect([0, 0.1, 0.49, 0.5, 1].map((at) => chapterAt(starts, at))).toEqual([
    null,
    0,
    0,
    2,
    3,
  ]);
  expect(chapterAt([], 0.5)).toBeNull();
});
