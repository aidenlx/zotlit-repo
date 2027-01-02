import { describe, expect, it } from "vitest";

import { checkFixturePages } from "./vault-pages.ts";

const PAGES = "packages/scripts/lib/fixture/vault-pages/";

function problems(page: string): string[] {
  return checkFixturePages([`${PAGES}page.md`], () => page);
}

describe("checkFixturePages", () => {
  it("reports a cited key that SEEDED_CITATION_KEYS does not declare, once", () => {
    expect(problems("[@newWork2024]; [@newWork2024, p. 2]")).toEqual([
      `${PAGES}page.md cites @newWork2024, which SEEDED_CITATION_KEYS does not declare: declare it in packages/scripts/lib/fixture/spec.ts with its expected resolution.`,
    ]);
  });

  it("leaves out keys in code and addresses that are not citations", () => {
    const page = [
      "Write `[@inlineKey]` to cite.",
      "```md",
      "[@fencedKey]",
      "```",
      "~~~~",
      "@tildeKey",
      "~~~~",
      "Mail someone@example.org.",
    ].join("\n");

    expect(problems(page)).toEqual([]);
  });
});
