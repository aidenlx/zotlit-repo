import { describe, expect, it } from "vitest";

import { valueText } from "./value-text.ts";

const annotation = {
  kind: "annotation",
  key: "ANN2HGHT",
  field: "comment",
  pageLabel: "12",
  snippet: "…orienting of attention to a cue…",
  ranges: [[14, 23]],
};

describe("valueText of the matches of a search", () => {
  it("writes each match of a list on its own line, with each line break of a snippet as a space", () => {
    expect(
      valueText([
        annotation,
        {
          kind: "abstract",
          key: "BK2MNTH2",
          field: "abstract",
          snippet: "Random sampling\r\nfor everyone,\nwith samples",
          ranges: [],
        },
      ]),
    ).toBe(
      "[annotation, comment, p. 12] …orienting of attention to a cue…\n[abstract, abstract] Random sampling for everyone, with samples",
    );
  });

  it("keeps the comma list of other records, and of a record with only some members of a match", () => {
    expect({
      names: valueText([{ name: "to-read" }, { name: "cited" }]),
      partial: valueText([
        { kind: "item", key: "ART2FULL", title: "Exact Matching" },
      ]),
      empty: valueText([]),
    }).toEqual({
      names: "to-read, cited",
      partial: "Exact Matching",
      empty: "",
    });
  });
});
