import { describe, expect, it } from "vitest";

import { blocksSince, pluginExpression } from "./plugin-steps.ts";

describe("the interface blocks of a phone step", () => {
  it("counts the gap that an open task holds when the gap began before the open", () => {
    const gaps = [
      [100, 4],
      [296, 143],
      [439, 4],
      [443, 56],
    ] as const;
    expect(blocksSince(gaps, 300)).toEqual([143, 4, 56]);
  });

  it("drops the gaps that ended before the step began", () => {
    expect(
      blocksSince(
        [
          [100, 180],
          [280, 20],
        ],
        300,
      ),
    ).toEqual([]);
  });

  it("gives the page the same rule", () => {
    const expression = pluginExpression(
      { vault: "Test", base: "http://127.0.0.1/", secret: "key", names: NAMES },
      {
        step: "open",
        path: "Note.md",
        selector: "p",
        preview: true,
        seconds: 1,
        settleMs: 0,
      },
      "open",
    );
    expect(expression).toContain("start + gap > at");
    expect(expression).toContain("blocksSince(beat.gaps, at)");
  });
});

const NAMES = {
  searchIndex: "",
  ready: "",
  status: "",
  removeRow: "",
  removeAction: "",
  pack: "",
  citationInstruction: "",
  refusals: [],
};
