import { describe, expect, it } from "vitest";

import { SEEDED_CITATION_KEYS } from "./spec.ts";
import { checkFixturePages } from "./vault-pages.ts";

const PAGES = "packages/scripts/lib/fixture/vault-pages/";
const [declared] = Object.keys(SEEDED_CITATION_KEYS);

function problems(doc: string, pages: Record<string, string>): string[] {
  const files: Record<string, string> = { "docs/fixture.md": doc };
  for (const [page, text] of Object.entries(pages)) files[PAGES + page] = text;
  return checkFixturePages(Object.keys(files), (path) => files[path]!);
}

const DOC = [
  "# The Fixture",
  "## Use the Fixture Vault",
  "`listed.md` checks a case.",
  "## Run a Paired Run",
  "`query-files/Paired.md` checks a case on a Paired Run.",
  "## Vault Cases",
  "`elsewhere.md` is named here only.",
  "",
].join("\n");

describe("checkFixturePages", () => {
  it("accepts a page named in either listing section, by file name or vault-relative path", () => {
    expect(
      problems(DOC, { "listed.md": "", "query-files/Paired.md": "" }),
    ).toEqual([]);
  });

  it("reports a page that the listing sections do not name", () => {
    expect(problems(DOC, { "elsewhere.md": "", "new.md": "" })).toEqual([
      expect.stringMatching(
        /^\S+\/elsewhere\.md has no entry in docs\/fixture\.md: list the page/u,
      ),
      expect.stringMatching(
        /^\S+\/new\.md has no entry in docs\/fixture\.md: list the page/u,
      ),
    ]);
  });

  it("accepts the declared Citation Keys of a page in each Pandoc form", () => {
    expect(
      problems(DOC, {
        "listed.md": `[@${declared}, p. 3] and [-@${declared}] and @${declared} says.`,
      }),
    ).toEqual([]);
  });

  it("reports a cited key that SEEDED_CITATION_KEYS does not declare, once", () => {
    expect(
      problems(DOC, { "listed.md": "[@newWork2024]; [@newWork2024, p. 2]" }),
    ).toEqual([
      `${PAGES}listed.md cites @newWork2024, which SEEDED_CITATION_KEYS does not declare: declare it in packages/scripts/lib/fixture/spec.ts with its expected resolution.`,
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

    expect(problems(DOC, { "listed.md": page })).toEqual([]);
  });
});
