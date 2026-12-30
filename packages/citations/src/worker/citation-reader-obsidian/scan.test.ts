import { expect, it } from "vitest";

import { scanNote } from "#worker/citation-index/scan-note.ts";
import { MARKDOWN_READER } from "#worker/reader.ts";
const CASES: [string, string, string][] = [
  ["front matter", "---\na: '[@x]'\n---\n[@a]\n", "a"],
  ["front matter", "---\na: x\n---  \n[@a]\n", "a"],
  ["front matter", "---\n[@a]\n", "a"],
  ["front matter", "x\n\n---\n[@a]\n---\n", "a"],
  ["comment", "%% [@x] %% [@a]\n", "a"],
  ["comment", "[@a%%x%%, p. 3]\n", "a, p. 3"],
  ["comment", "[@a, p. 3 %%check%%]\n", "a, p. 3"],
  ["comment", "a %%\n\n[@x]\n\n%% [@a]\n", "a"],
  ["comment", "[@a]\n\n%% open\n\n[@x]\n", "a"],
  ["comment", "`%%` [@a] `%%`\n", "a"],
  ["comment", "\\%% [@a]\n", "a"],
  ["comment", "```\n%%\n```\n[@a]\n", "a"],
  ["comment", "%%zt-managed%%\n[@a]\n%%/zt-managed%%\n", "a"],
  ["math block", "$$\nx [@x]\n\n[@x]\n$$\n[@a]\n", "a"],
  ["math block", "[@a]\n\n$$\nx [@x]\n\n[@x]\n", "a"],
  ["math block", "[@a]\n$$\n[@x]\n$$\n", "a"],
  ["math block", "> $$\n> [@x]\n\n[@a]\n", "a"],
  ["math block", "- $$\n  [@x]\n- [@a]\n", "a"],
  ["math block", "$$x$$ [@a]\n", "a"],
  ["math block", "It costs $$ [@a]\n", "a"],
  ["math block", "`$$` [@a]\n", "a"],
  ["wikilink", "[[@x]] [@a]\n", "a"],
  ["wikilink", "[see [[Note#Part|here]] @a]\n", "a"],
  ["wikilink", "[[Note|@x]] [@a]\n", "a"],
  ["embed", "![[@x]] [@a]\n", "a"],
  ["highlight", "==[@a]== [==x== @b]\n", "a | b"],
  ["callout", "> [!note] [@a]\n> [@b]\n", "a | b"],
  ["task", "- [ ] [@a]\n- [x] @b [p. 3]\n", "a | b, p. 3"],
  ["tag", "#tag/@x [@a]\n", "a"],
  ["block id", "[@a] ^id1\n", "a"],
  ["footnote", "a[^1] ^[see @a]\n\n[^1]: [@b]\n", "b | a"],
  ["inline math", "$[@x]$ [@a]\n", "a"],
  ["HTML", "<div>[@a]</div>\n", "a"],
  ["code", "    [@x]\n\n`[@x]` [@a]\n", "a"],
];
it.each(CASES)("%s in %s", (_name, text, want) => {
  expect(
    scanNote(text)
      .citations.map((c) =>
        c.items
          .map(
            (i) => i.citationKey + (i.locator?.value === "3" ? ", p. 3" : ""),
          )
          .join("; "),
      )
      .join(" | "),
  ).toBe(want);
});

it("keeps highlighted citation prefixes after hiding comments with mark enabled for export", () => {
  expect(
    scanNote("[==see== %%hide%% @a]").citations[0]?.pandoc[0]?.citationPrefix,
  ).toEqual([{ t: "Span", c: [["", ["mark"], []], [{ t: "Str", c: "see" }]] }]);
  expect(MARKDOWN_READER).toContain("+mark");
});
