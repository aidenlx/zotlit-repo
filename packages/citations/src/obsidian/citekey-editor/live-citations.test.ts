import type { Block, Citation } from "#worker/citation-engine/ast.ts";
import { beforeAll, expect, it } from "vitest";

import { createPandocRuntime } from "@zotlit/pandoc-pack/worker/runtime.ts";

import { liveCitations } from "./decorate.ts";

import { readPandocBinary } from "#__fixtures__/pandoc/export-engine.ts";
import { scanNote } from "#worker/citation-index/scan-note.ts";
import { MARKDOWN_READER } from "#worker/reader.ts";

let reader: Awaited<ReturnType<typeof createPandocRuntime>>;
beforeAll(async () => {
  reader = await createPandocRuntime(await readPandocBinary(), () => {});
});

function cites(markdown: string, open: boolean, endsDefinition: boolean) {
  const { stdout } = reader.convert({
    options: { from: MARKDOWN_READER, to: "json" },
    stdin: markdown,
    files: {},
  });
  const formatted: (readonly Citation[])[] = [];
  const unclosed: (readonly Citation[])[] = [];
  JSON.parse(stdout, (_, node: Block | null) => {
    if (node?.t !== "Para" && node?.t !== "Plain" && node?.t !== "Header")
      return node;
    const inlines = node.t === "Header" ? node.c[2] : node.c;
    let draft = false;
    for (const inline of inlines) {
      if (endsDefinition && inline.t === "SoftBreak") draft = false;
      if (inline.t !== "Cite") continue;
      const group = inline.c[0];
      const first = group[0]!;
      if (open && first.citationId === "draft") draft = true;
      if (draft && first.citationMode.t === "AuthorInText")
        unclosed.push(group);
      else formatted.push(group);
    }
    return node;
  });
  return {
    formatted: formatted.map(identity),
    unclosed: unclosed.map(identity),
  };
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
  ["unindented prose", `${footnote}DRAFT\nNEXT`, true],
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

for (const [name, template, endsDefinition = false] of structures) {
  it.each(variants)(`${name} with %s citation`, (variant, draft) => {
    const markdown = template
      .replace("DRAFT", draft)
      .replace("NEXT", narrative);
    const { formatted, unclosed } = liveCitations(
      markdown,
      scanNote(markdown).citations,
    );
    expect({
      formatted: formatted.map((group) => identity(group.pandoc)),
      unclosed: unclosed.map((group) => identity(group.pandoc)),
    }).toEqual(cites(markdown, variant === "open", endsDefinition));
  });
}
