import type { CitationKeyState } from "#obsidian/citation-text/present.ts";
import { describe, expect, it } from "vitest";

import {
  citationRanges as ranges,
  citekeyMarks as marks,
  isFootnoteTokenClass,
  marksOutside,
  stateCitekeyMarks,
} from "./decorate.ts";

import { scanNote } from "#worker/citation-index/scan-note.ts";
const citationRanges = (text: string) => ranges(text, scanNote(text).citations);
const citekeyMarks = (text: string) => marks(citationRanges(text));

describe("citekeyMarks", () => {
  it("marks a bare citekey without its surrounding text", () => {
    expect(citekeyMarks("See @doe2024 for more.")).toEqual([
      { start: 4, end: 12, citekey: "doe2024" },
    ]);
  });

  it("marks every key of a citation cluster on its own", () => {
    expect(citekeyMarks("[see @a, p. 3; @b]")).toEqual([
      { start: 5, end: 7, citekey: "a" },
      { start: 15, end: 17, citekey: "b" },
    ]);
  });

  it("leaves the author-suppression dash outside the mark", () => {
    expect(citekeyMarks("[-@doe2024]")).toEqual([
      { start: 2, end: 10, citekey: "doe2024" },
    ]);
  });

  it("marks a braced key up to its closing brace", () => {
    expect(citekeyMarks("@{https://example.com/paper}")).toEqual([
      { start: 0, end: 28, citekey: "https://example.com/paper" },
    ]);
  });

  it("finds nothing in an email address", () => {
    expect(citekeyMarks("write to me@example.com today")).toEqual([]);
  });
});

describe("stateCitekeyMarks", () => {
  it("attaches resolution state per mark, keeping their spans and citekeys", () => {
    const marks = citekeyMarks("[see @a, p. 3; @b; @c]");
    const states = new Map<string, CitationKeyState>([
      ["a", "resolved"],
      ["b", "missing"],
      ["c", "ambiguous"],
    ]);
    expect(stateCitekeyMarks(marks, (citekey) => states.get(citekey)!)).toEqual(
      [
        { start: 5, end: 7, citekey: "a", state: "resolved" },
        { start: 15, end: 17, citekey: "b", state: "missing" },
        { start: 19, end: 21, citekey: "c", state: "ambiguous" },
      ],
    );
  });
});

describe("isFootnoteTokenClass", () => {
  it("reads the body of an inline note and a footnote marker as footnote text", () => {
    expect(isFootnoteTokenClass("footref inline-footnote")).toBe(true);
    expect(isFootnoteTokenClass("footref hmd-barelink link")).toBe(true);
  });

  it("leaves ordinary text alone", () => {
    expect(isFootnoteTokenClass("")).toBe(false);
    expect(isFootnoteTokenClass("em strong")).toBe(false);
  });
});

describe("citationRanges", () => {
  it("leaves an open group in source while keeping standalone and closed citations", () => {
    const text =
      "@first [@ke\n\n[@doe2024, p. 4. Other work [@smith; @lee].\n\n[see\n@a; @b\n\n[@key, p. 4 \\]\n\n[@other, p. 4 see `[x]`\n\n[@last] and @author";
    expect(citationRanges(text).map((group) => group.source)).toEqual([
      "@first",
      "[@smith; @lee]",
      "@a",
      "@b",
      "[@last]",
      "@author",
    ]);
  });

  it("keeps narrative citations after literal brackets in code and prose", () => {
    const text =
      "The character `[` appears in @ioannidis2005.\n\nA literal \\[ before @rougier2014.";
    expect(citationRanges(text).map((group) => group.source)).toEqual([
      "@ioannidis2005",
      "@rougier2014",
    ]);
  });

  it("ends an open group at its Markdown block or table cell", () => {
    const text = [
      "- Draft [@rougier2014, p. 4\n- As @ioannidis2005 observed.",
      '```python\nprint("[")\n```\nAs @smith observed.',
      "Draft [@a\n  \nAs @lee observed.",
      "| Draft | Final |\n| --- | --- |\n| [@b | As @doe observed. |",
    ].join("\n\n");
    expect(citationRanges(text).map((group) => group.source)).toEqual([
      "@ioannidis2005",
      "@smith",
      "@lee",
      "@doe",
    ]);
  });

  it("ends an open group before the next definition or unindented prose", () => {
    const text = [
      "Notes.[^1][^2]",
      "",
      "[^1]: Draft [@rougier2014, p. 4;",
      "    @continued;",
      "[^2]: As @ioannidis2005 observed. Draft [@other;",
      "@smith observed.",
    ].join("\n");
    expect(citationRanges(text).map((group) => group.source)).toEqual([
      "@ioannidis2005",
      "@smith",
    ]);
  });

  it("reads a cluster whole and a bare key on its own", () => {
    expect(
      citationRanges("Blah [see @a, p. 3; @b] and @c.").map(
        (citation) => citation.source,
      ),
    ).toEqual(["[see @a, p. 3; @b]", "@c"]);
  });

  it("keeps each key at its offset within the citation's own source", () => {
    expect(citationRanges("x [see @a; @b] y")).toEqual([
      {
        start: 2,
        end: 14,
        source: "[see @a; @b]",
        keys: [
          { citekey: "a", start: 5, end: 7 },
          { citekey: "b", start: 9, end: 11 },
        ],
      },
    ]);
  });

  it("takes the author-suppression dash into the citation", () => {
    expect(
      citationRanges("-@doe2024 said so.").map((citation) => citation.source),
    ).toEqual(["-@doe2024"]);
  });

  it("reads a citation with code in its prefix, and none whose key is in code", () => {
    const text = "[`grep` in @a] and `[@b]`";
    expect(citationRanges(text).map((c) => c.source)).toEqual([
      "[`grep` in @a]",
    ]);
  });

  it("reads no citation inside a wikilink or an embed", () => {
    expect(
      citationRanges("[[@a]], ![[@b]], and [@c]").map(
        (citation) => citation.source,
      ),
    ).toEqual(["[@c]"]);
    expect(citekeyMarks("[[@a|A]] and @c")).toEqual([
      { start: 13, end: 15, citekey: "c" },
    ]);
  });
});

describe("marksOutside", () => {
  const line = "[see @a; @b] and @c";

  it("drops the marks a replaced citation covers", () => {
    const [cluster] = citationRanges(line);
    expect(marksOutside(citekeyMarks(line), [cluster!])).toEqual([
      { start: 17, end: 19, citekey: "c" },
    ]);
  });
});
