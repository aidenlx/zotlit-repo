import type { Citation, Inline } from "#worker/citation-engine/ast.ts";
import { beforeAll, expect, it } from "vitest";

import { createPandocRuntime } from "@zotlit/pandoc-pack/worker/runtime.ts";

import { liveCitations } from "./decorate.ts";

import { readPandocBinary } from "#__fixtures__/pandoc/export-engine.ts";
import { ParsedNote } from "#obsidian/citation-index/parsed-note.ts";
import { scanNote } from "#worker/citation-index/scan-note.ts";
import { MARKDOWN_READER } from "#worker/reader.ts";

let reader: Awaited<ReturnType<typeof createPandocRuntime>>;
beforeAll(async () => {
  reader = await createPandocRuntime(await readPandocBinary(), () => {});
});

function compare(markdown: string, drafts: readonly string[]) {
  const note = new ParsedNote(markdown, scanNote(markdown));
  const input = note.exportInput();
  const { stdout } = reader.convert({
    options: { from: MARKDOWN_READER, to: "json" },
    stdin: input.markdown,
    files: {},
  });
  const formatted: (readonly Citation[])[] = [];
  const unclosed: (readonly Citation[])[] = [];
  JSON.parse(stdout, (_, node: Inline | null) => {
    if (node?.t === "Cite") {
      const group = node.c[0].map((item) => ({
        ...item,
        citationId: input.literalKeys.get(item.citationId) ?? item.citationId,
      }));
      if (drafts.includes(group[0]!.citationId)) unclosed.push(group);
      else formatted.push(group);
    }
    return node;
  });
  const live = liveCitations(markdown, note.record.citations);
  expect({
    formatted: live.formatted.map((group) => identity(group.pandoc)),
    unclosed: live.unclosed.map((group) => identity(group.pandoc)),
  }).toEqual({
    formatted: formatted.map(identity),
    unclosed: unclosed.map(identity),
  });
}

const table = "| Draft | Final |\n| --- | --- |\n";
const callout = "> [!note] Review\n> ";
const footnote = "Notes.[^1]\n\n[^1]: ";
const narrative = "As @final observed.";
const structures = [
  ["same paragraph", "DRAFT NEXT"],
  ["soft break", "DRAFT\nNEXT"],
  ["hard break", "DRAFT  \nNEXT"],
  ["next paragraph", "DRAFT\n\nNEXT"],
  ["space-only line", "DRAFT\n  \nNEXT"],
  ["list continuation", "- DRAFT\n  NEXT"],
  ["next item", "- DRAFT\n- NEXT"],
  ["task list", "- [ ] DRAFT\n- [ ] NEXT"],
  ["nested list", "- DRAFT\n  - NEXT"],
  ["quoted items", "> - DRAFT\n> - NEXT"],
  ["quoted nested list", "> - DRAFT\n>   - NEXT"],
  ["blockquote", "> DRAFT\n> NEXT"],
  ["heading", "## DRAFT\nNEXT"],
  ["same cell", `${table}| DRAFT NEXT | text |`],
  ["next cell", `${table}| DRAFT | NEXT |`],
  ["next row", `${table}| DRAFT | text |\n| NEXT | text |`],
  ["below table", `${table}| DRAFT | text |\nNEXT`],
  ["next definition", "Notes.[^1][^2]\n\n[^1]: DRAFT\n[^2]: NEXT"],
  ["unindented prose", `${footnote}DRAFT\nNEXT`],
  ["after footnote", `${footnote}DRAFT\n\nNEXT`],
  ["footnote continuation", `${footnote}DRAFT\n    NEXT`],
  ["fence", "```python\nprint('[ DRAFT')\n```\nNEXT"],
  ["inline code", "`[ DRAFT` NEXT"],
  ["code in cell", `${table}| \`[ DRAFT\` NEXT | text |`],
  ["escaped bracket", "Literal \\[ DRAFT NEXT"],
  ["escaped bracket in cell", `${table}| Literal \\[ DRAFT NEXT | text |`],
  ["callout paragraph", `${callout}DRAFT NEXT`],
  ["callout next paragraph", `${callout}DRAFT\n>\n> NEXT`],
  ["callout title", "> [!note] DRAFT\n> NEXT"],
  ["outside callout", `${callout}DRAFT\n\nNEXT`],
  ["later closed group", "DRAFT and [@final]"],
  ["escaped closer", "DRAFT \\] NEXT"],
  ["code closer", "DRAFT `]` NEXT"],
  ["multiline prefix", "DRAFT\nsee\nNEXT"],
  ["prefix before the key", "DRAFT and [see\n@final]"],
  ["suppressed author", "DRAFT and -@final"],
  ["numbered work", "DRAFT\n\nSee [@final]."],
] as const;

const variants = [
  ["open", "Draft [@draft, p. 4"],
  ["bare", "Draft @draft, p. 4"],
  ["closed", "Draft [@draft, p. 4]"],
] as const;

function identity(group: readonly Citation[]) {
  return group.map(({ citationId, citationMode }) => [
    citationId,
    citationMode.t,
  ]);
}

for (const [name, template] of structures) {
  it.each(variants)(`${name} with %s citation`, (variant, draft) => {
    const markdown = template
      .replace("DRAFT", draft)
      .replace("NEXT", narrative);
    compare(markdown, variant === "open" ? ["draft"] : []);
  });
}

it.each([
  ["inline interval", `The probability lies in $[0,1)$. ${narrative}`, []],
  ["display math", `$$\nx \\in [0,1)\n$$\n${narrative}`, []],
  ["Obsidian comment", `%% Draft [@draft, p. 4 %% ${narrative}`, []],
  ["HTML comment", `<!-- Draft [@draft, p. 4 --> ${narrative}`, []],
  ["stray bracket", `The symbol [ opens a group. ${narrative}`, []],
  ["suppressed draft", "Draft [-@draft, p. 4 and [@final].", ["draft"]],
  ["second key", "Draft [@draft, p. 4; @second", ["draft", "second"]],
  ["suppressed second key", "Draft [@draft; -@second", ["draft", "second"]],
  [
    "indented continuation",
    `${footnote}[@draft;\n    @second`,
    ["draft", "second"],
  ],
  ["unindented continuation", `${footnote}[@draft;\n@final`, ["draft"]],
  ["commented closer", "Draft [@draft %% ] %% and @final", ["draft"]],
  ["HTML closer", "Draft [@draft <!-- ] --> and @final", ["draft"]],
  ["math closer", "Draft [@draft $(0,1]$ and @final", ["draft"]],
  ["quoted continuation", "> [@draft;\n> @second", ["draft", "second"]],
  ["separate paragraphs", "[@draft;\n\n@final", ["draft"]],
  ["end of draft", "[@draft and @final; @other", ["draft"]],
  ["escaped opener", "Literal \\[@final", []],
  ["escaped separator", "[@draft\\; @final", ["draft"]],
  ["unclosed prefix", "[see @final; @other", []],
  [
    "three keys",
    "[-@draft; @second; -@third and @final",
    ["draft", "second", "third"],
  ],
] as const)("%s", (_, markdown, drafts) => compare(markdown, drafts));
