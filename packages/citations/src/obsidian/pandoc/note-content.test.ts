import type { Inline } from "#worker/citation-engine/ast.ts";
import { describe, expect, it } from "vitest";

import { noteContent } from "./inline-content.tsx";

function str(text: string): Inline {
  return { t: "Str", c: text };
}

describe("noteContent", () => {
  it("reads a note's paragraph as the flow it holds", () => {
    expect(
      noteContent([
        str("Zeta (2020)"),
        {
          t: "Note",
          c: [
            {
              t: "Para",
              c: [
                str("Ann Zeta,"),
                { t: "Space" },
                { t: "Emph", c: [str("A study")] },
              ],
            },
          ],
        },
      ]),
    ).toEqual([
      str("Ann Zeta,"),
      { t: "Space" },
      { t: "Emph", c: [str("A study")] },
    ]);
  });

  it("reaches a note the style wrapped in an element of its own", () => {
    expect(
      noteContent([
        {
          t: "Superscript",
          c: [{ t: "Note", c: [{ t: "Para", c: [str("Ann Zeta.")] }] }],
        },
      ]),
    ).toEqual([str("Ann Zeta.")]);
  });

  it("reads nothing off a citation the style wrote inline", () => {
    expect(noteContent([str("(Zeta 2020)")])).toEqual([]);
  });
});
