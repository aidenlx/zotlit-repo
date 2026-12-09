import { describe, expect, it } from "vitest";

import { stringContaining } from "@zotlit/shared/__fixtures__/matchers";

import { checkSkill, countGuide, coversSkill } from "./agent-guide-size.ts";

const words = (count: number) =>
  Array.from({ length: count }, (_, index) => `w${index}`).join(" ");
const message = (result: ReturnType<typeof checkSkill>) =>
  result.ok ? "" : result.message;

describe("countGuide", () => {
  it("counts lines and words outside the generated blocks", () => {
    const text = [
      "# Guide",
      "one two three",
      "<!-- BEGIN:turborepo-agent-rules -->",
      "many words that a tool writes",
      "<!-- END:turborepo-agent-rules -->",
      "<!-- intent-skills:start -->",
      "more tool words",
      "<!-- intent-skills:end -->",
      "four",
      "",
    ].join("\n");
    expect(countGuide(text)).toEqual({ lines: 3, words: 6 });
  });

  it("closes a generated block only with its own end marker", () => {
    expect(() =>
      countGuide(
        [
          "<!-- intent-skills:start -->",
          "tool words",
          "hand-written words",
          "<!-- BEGIN:turborepo-agent-rules -->",
          "tool words",
          "<!-- END:turborepo-agent-rules -->",
        ].join("\n"),
      ),
    ).toThrow("line 1: <!-- intent-skills:start --> has no end marker");
  });

  it("closes a block only at an end marker with the exact name, with any space around it", () => {
    expect(
      countGuide(
        [
          "<!-- intent-skills:start -->",
          "tool words",
          "<!--   intent-skills:end   -->",
          "one",
        ].join("\n"),
      ),
    ).toEqual({ lines: 1, words: 1 });
    expect(() =>
      countGuide(
        [
          "<!-- intent-skills:start -->",
          "tool words",
          "<!-- intent- skills:end -->",
          "one",
        ].join("\n"),
      ),
    ).toThrow("line 1: <!-- intent-skills:start --> has no end marker");
  });

  it("refuses a generated block without its end marker", () => {
    expect(() =>
      countGuide(
        ["# Guide", "<!-- intent-skills:start -->", "words", "more"].join("\n"),
      ),
    ).toThrow("line 2: <!-- intent-skills:start --> has no end marker");
  });
});

describe("coversSkill", () => {
  it("covers a skill with no lock entry or with an edited copy, and leaves out a vendored copy", () => {
    const lock = {
      edited: { computedHash: "" },
      vendored: { computedHash: "abc" },
      wayfinder: { computedHash: "" },
    };
    expect(coversSkill("own", lock)).toBe(true);
    expect(coversSkill("edited", lock)).toBe(true);
    expect(coversSkill("vendored", lock)).toBe(false);
    expect(coversSkill("wayfinder", lock)).toBe(false);
  });
});

describe("checkSkill", () => {
  const path = ".agents/skills/example/SKILL.md";

  it.each([
    [1200, true],
    [1201, false],
  ])("an unlisted skill with %i words passes: %s", (count, ok) => {
    expect(checkSkill(path, words(count), undefined).ok).toBe(ok);
  });

  it("names the file, the count, the limit and the remedy", () => {
    const text = message(checkSkill(path, words(1500), undefined));
    expect(text).toContain(path);
    expect(text).toContain("1,500 words");
    expect(text).toContain("limit of 1,200 words");
    expect(text).toContain("sibling file that SKILL.md links");
  });

  it("passes a listed skill at its ceiling and fails it above", () => {
    expect(checkSkill(path, words(2000), 2000)).toEqual({ ok: true });
    expect(message(checkSkill(path, words(2001), 2000))).toContain(
      "2,001 words, above its ceiling of 2,000 words in SKILL_CEILINGS",
    );
  });

  it("passes a listed skill that is now under the limit with a note to remove it", () => {
    expect(checkSkill(path, words(800), 2000)).toEqual({
      ok: true,
      note: stringContaining("remove it from SKILL_CEILINGS"),
    });
  });
});
