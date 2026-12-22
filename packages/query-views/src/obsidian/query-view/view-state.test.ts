import { describe, expect, it } from "vitest";

import { anyOf } from "@zotlit/shared/__fixtures__/matchers";

import { NO_RESULTS } from "./results.ts";
import {
  bodyShows,
  canRunQueryView,
  layoutProblems,
  textProblems,
} from "./view.tsx";

import { parseQueryFile } from "#core/query-view/query-file.ts";

describe("canRunQueryView", () => {
  const file = parseQueryFile(
    "views:\n  - name: Items\n    type: table\n    from: items\n",
  );
  const view = file.views[0]!;

  it("runs only a parsed view with no presentation problem", () => {
    expect(canRunQueryView({ file, view, problems: [] })).toBe(true);
    expect(canRunQueryView({ file: null, view, problems: [] })).toBe(false);
    expect(canRunQueryView({ file, view: null, problems: [] })).toBe(false);
    expect(canRunQueryView({ file, view, problems: ["Wrong layout"] })).toBe(
      false,
    );
  });
});

describe("textProblems", () => {
  const shown = (text: string) => {
    const file = parseQueryFile(text);
    const view = file.views[0]!;
    const found = textProblems(file, view, null);
    return {
      ...found,
      runs: canRunQueryView({ file, view, problems: found.problems }),
    };
  };
  const TABLE = "views:\n  - type: table\n    name: Papers\n    from: items\n";

  it("runs the block of a mistyped key and names the key it means above the rows", () => {
    expect(shown(`filter: title.contains("survey")\n${TABLE}`)).toEqual({
      problems: [],
      textWarnings: [anyOf(String)],
      runs: true,
    });
  });

  it("runs a view copied from a Bases file and names each key that ZotLit does not read", () => {
    expect(
      shown(`summaries:\n  title: Unique\n${TABLE}    rowHeight: tall\n`),
    ).toEqual({
      problems: [],
      textWarnings: [anyOf(String), anyOf(String)],
      runs: true,
    });
  });

  it("stops a view whose known key has a wrong value", () => {
    expect(shown(`${TABLE}    limit: -1\n`)).toEqual({
      problems: [anyOf(String)],
      textWarnings: [],
      runs: false,
    });
  });
});

describe("layoutProblems", () => {
  it("names an unsupported layout without treating the file as runnable", () => {
    const view = parseQueryFile(
      "views:\n  - name: Items\n    type: kanban\n    from: items\n",
    ).views[0]!;
    expect(layoutProblems(view).join(" ")).toContain("kanban");
  });

  it("names a problem for a layout that cannot show the view's dataset", () => {
    const [annotations, table] = parseQueryFile(
      "views:\n  - name: Cards\n    type: annotations\n    from: items\n  - name: Table\n    type: table\n    from: annotations\n",
    ).views;
    expect(layoutProblems(annotations!)).toEqual([anyOf(String)]);
    expect(layoutProblems(table!)).toEqual([anyOf(String)]);
  });
});

describe("bodyShows", () => {
  const result = (count: number) => ({ ...NO_RESULTS, count });

  it("shows the layout while the first result loads, so the table can draw its header", () => {
    expect(bodyShows({ phase: "loading", problems: [], results: null })).toBe(
      "rows",
    );
  });

  it("keeps rows with a failed run when prior rows remain, and shows a problem without them", () => {
    expect(
      bodyShows({ phase: "failed", problems: [], results: result(1) }),
    ).toBe("rows");
    expect(
      bodyShows({ phase: "failed", problems: [], results: result(0) }),
    ).toBe("problem");
    expect(
      bodyShows({ phase: "ready", problems: [], results: result(0) }),
    ).toBe("empty");
  });
});
