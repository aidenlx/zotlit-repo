import { describe, expect, it } from "vitest";

import type { Segment } from "./match-snippet.ts";
import { fromFirstMatch, matchSnippet } from "./match-snippet.ts";

const SMALL =
  "Co-citation in the Scientific Literature: A New Measure of the Relationship between Two Documents";
const COMPLEX =
  "Complex information processing: a file structure for the complex, the changing and the indeterminate";

const shown = (segments: readonly Segment[]): string =>
  segments.map(({ text, marked }) => (marked ? `[${text}]` : text)).join("");

const at = (text: string, part: string): [number, number] => {
  const start = text.indexOf(part);
  return [start, start + part.length];
};

describe("matchSnippet", () => {
  it("shows a text with no match whole when it fits the budget", () => {
    expect(shown(matchSnippet("Small (1973)", [], 30))).toBe("Small (1973)");
  });

  it("shows a short title whole with its match marked", () => {
    expect(
      shown(
        matchSnippet("Prospect Theory", [at("Prospect Theory", "Theory")], 60),
      ),
    ).toBe("Prospect [Theory]");
  });

  it("cuts a long title at its end when the match is in the visible part", () => {
    expect(shown(matchSnippet(COMPLEX, [at(COMPLEX, "information")], 60))).toBe(
      "Complex [information] processing: a file structure for the co…",
    );
  });

  it("keeps the start of the title and a window around a match past the cut", () => {
    expect(shown(matchSnippet(SMALL, [at(SMALL, "Relationship")], 60))).toBe(
      "Co-citation in the … the [Relationship] between Two Documents",
    );
  });

  it("marks each match in the visible part when the first one is visible", () => {
    expect(
      shown(
        matchSnippet(
          SMALL,
          [
            at(SMALL, "Co-citation"),
            at(SMALL, "Measure"),
            at(SMALL, "Documents"),
          ],
          60,
        ),
      ),
    ).toBe("[Co-citation] in the Scientific Literature: A New [Measure] of…");
  });

  it("shows a match at the very end of the title", () => {
    expect(shown(matchSnippet(SMALL, [at(SMALL, "Documents")], 60))).toBe(
      "Co-citation in the … the Relationship between Two [Documents]",
    );
  });

  it("puts a window with an ellipsis on each side when more text follows the match", () => {
    const long = `${SMALL}, with an appendix on the citation index`;
    expect(shown(matchSnippet(long, [at(long, "Relationship")], 50))).toBe(
      "Co-citation in … [Relationship] between Two…",
    );
  });

  it("counts a CJK character as two columns and keeps the match of a CJK title", () => {
    const title =
      "社会科学研究における東京大学の歴史と大学改革についての長い題名の論文を書いてみた結果として得られた知見";
    const snippet = shown(matchSnippet(title, [at(title, "知見")], 40));
    expect(snippet).toBe("社会科学研究 … た結果として得られた[知見]");
  });

  it("cuts a title between characters outside the Basic Multilingual Plane", () => {
    const title = `${"𝒜".repeat(40)} end`;
    const snippet = matchSnippet(title, [], 20)
      .map(({ text }) => text)
      .join("");
    expect(snippet).toBe(`${"𝒜".repeat(19)}…`);
  });
});

describe("fromFirstMatch", () => {
  const PROTOCOL =
    "Zebrafish larvae number 1 respond to the stimulus within the expected time, as the protocol says.";

  it("starts a text at a word shortly before its first match, with … where it cuts", () => {
    expect(shown(fromFirstMatch(PROTOCOL, [at(PROTOCOL, "protocol")]))).toBe(
      "…as the [protocol] says.",
    );
  });

  it("shows a text whole when its first match is near its start, or when it has no match", () => {
    expect(shown(fromFirstMatch(SMALL, [at(SMALL, "Scientific")]))).toBe(
      "Co-citation in the [Scientific] Literature: A New Measure of the Relationship between Two Documents",
    );
    expect(shown(fromFirstMatch(SMALL, []))).toBe(SMALL);
  });

  it("starts a text with no space before its match at a character, and a long word at the match", () => {
    const title =
      "社会科学研究における東京大学の歴史と大学改革についての長い題名の論文";
    expect(shown(fromFirstMatch(title, [at(title, "論文")]))).toBe(
      "…の長い題名の[論文]",
    );
    const long = `${"x".repeat(40)}word`;
    expect(shown(fromFirstMatch(long, [[40, 44]]))).toBe("…[word]");
  });

  it("keeps a marked match within the first columns of any text that has one", () => {
    let seed = 7;
    const next = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed / 2_147_483_648;
    };
    const WORDS = [
      "a",
      "attention",
      "研究",
      "𝒜𝒜",
      "memory",
      "x".repeat(30),
      "of",
      "the",
    ];
    for (let run = 0; run < 2000; run++) {
      const words = Array.from(
        { length: 1 + Math.floor(next() * 40) },
        () => WORDS[Math.floor(next() * WORDS.length)]!,
      );
      const text = words.join(next() < 0.8 ? " " : "");
      const starts = words.map((_, index) =>
        words.slice(0, index).reduce((sum, word) => sum + word.length, 0),
      );
      const picked = Math.floor(next() * words.length);
      const joiner = text.length === words.join("").length ? 0 : 1;
      const from = starts[picked]! + picked * joiner;
      const range: [number, number] = [from, from + words[picked]!.length];
      const segments = fromFirstMatch(text, [range]);
      const before = segments.findIndex(({ marked }) => marked);
      expect(before).toBeGreaterThanOrEqual(0);
      const lead = segments
        .slice(0, before)
        .map(({ text: part }) => part)
        .join("");
      expect(Array.from(lead).length).toBeLessThanOrEqual(24);
      expect(segments[before]!.text).toBe(text.slice(...range));
      const whole = segments.map(({ text: part }) => part).join("");
      expect(text.endsWith(whole.replace(/^…/u, ""))).toBe(true);
    }
  });
});
