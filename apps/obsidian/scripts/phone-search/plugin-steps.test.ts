import { describe, expect, it } from "vitest";

import {
  blocksSince,
  pluginExpression,
  searchWord,
  showsAnswer,
} from "./plugin-steps.ts";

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

describe("the search step of the Library View", () => {
  it("stops the clock on the rows of the answer, and not on a row of the earlier list", () => {
    const earlier = ["AAAA1111", "BBBB2222"];
    expect(showsAnswer([], earlier)).toBe(false);
    expect(showsAnswer(["AAAA1111", "BBBB2222"], earlier)).toBe(false);
    expect(showsAnswer(["CCCC3333", "BBBB2222"], earlier)).toBe(false);
    expect(showsAnswer(["CCCC3333"], earlier)).toBe(true);
  });

  it("takes the first word that no row of the earlier list holds", () => {
    const rows = ["On Reading, Smith · 2019", "Field notes, Okafor · 2021"];
    expect(searchWord(["smith", "okaf", "Tanak", "Lopez"], rows, false)).toBe(
      "Tanak",
    );
    expect(() => searchWord(["smith"], rows, false)).toThrow(
      /^Every search word is in a row of Recent: add a search word/,
    );
  });

  it("stops when Recent shows no rows and no refusal, and goes on after a refusal", () => {
    expect(() => searchWord(["Tanak"], [], false)).toThrow(
      /^Recent showed no rows and no refusal: check that the library synced/,
    );
    expect(searchWord(["Tanak"], [], true)).toBe("Tanak");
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
