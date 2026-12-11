import { describe, expect, it } from "vitest";

import { NO_RESULTS } from "./results.ts";
import { bodyShows, canRunQueryView, layoutProblems } from "./view.tsx";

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

describe("layoutProblems", () => {
  it("names an unsupported layout without treating the file as runnable", () => {
    const view = parseQueryFile(
      "views:\n  - name: Items\n    type: kanban\n    from: items\n",
    ).views[0]!;
    expect(layoutProblems(view).join(" ")).toContain("kanban");
  });

  it("names the dataset that each layout shows", () => {
    const [annotations, table] = parseQueryFile(
      "views:\n  - name: Cards\n    type: annotations\n    from: items\n  - name: Table\n    type: table\n    from: annotations\n",
    ).views;
    expect(layoutProblems(annotations!)).toEqual([
      'The Annotations layout shows "from: annotations" only.',
    ]);
    expect(layoutProblems(table!).join(" ")).toContain(
      'The Table layout shows "from: ',
    );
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
