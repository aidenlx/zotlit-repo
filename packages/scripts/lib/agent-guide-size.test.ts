import { describe, expect, it } from "vitest";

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
});

describe("coversSkill", () => {
  it("covers a skill with no lock entry or with an edited copy, and leaves out a vendored copy", () => {
    const lock = {
      edited: { computedHash: "" },
      vendored: { computedHash: "abc" },
    };
    expect(coversSkill("own", lock)).toBe(true);
    expect(coversSkill("edited", lock)).toBe(true);
    expect(coversSkill("vendored", lock)).toBe(false);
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

  it("passes a listed skill at its ceiling and fails it above", () => {
    expect(checkSkill(path, words(2000), 2000)).toEqual({ ok: true });
    expect(message(checkSkill(path, words(2001), 2000))).toContain(
      "2,001 words, above its ceiling of 2,000 words in SKILL_CEILINGS",
    );
  });
});
