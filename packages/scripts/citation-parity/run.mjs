import { deepStrictEqual } from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { parseSync, Visitor } from "oxc-parser";

import { load } from "./load.mjs";
const { scanCitations } = load("#worker/citation-reader/groups.ts");
const { readerOptions } = load("#worker/reader.ts");
import { compare } from "./compare.mjs";
import { generated } from "./generate.mjs";
const { pandocCitation, readWrittenCitation } = load(
  "#worker/citation-index/pandoc.ts",
);
export const BROKEN = [
  ["footnote", "[see [^1] @K]"],
  ["html", "[see <u>x</u> @K]"],
  ["tag", "[see #tag @K]"],
  ["key inside markup", "[see *a @K*]"],
  ["semicolon inside markup", "[see ==a; b== @K]"],
  ["locator after a suppressed author", "-@K [p. 3]"],
  ["math", "[see $x$ @K]"],
  ["semicolon in a highlight of a suffix", "[@K, ==a; b==]"],
].map(([name, note]) => ({ cls: "broken", name, note }));
const { formatPandocCitation } = load("@zotlit/templates/pandoc-citation");
const { LOCATOR_TERMS } = load("#worker/citation-reader/terms.ts");
const { pandoc: official } = await import("./truth.mjs");
const { MARKDOWN_READER } = load("#worker/reader.ts");
const labels = new Set([
  ...LOCATOR_TERMS.values(),
  ...[...LOCATOR_TERMS.keys()].filter((term) => !term.includes(" ")),
]);
const affixes = [
  ["", ""],
  ['see "a" and “b” ', ', “c” and "d"'],
  ["*cf.* e.g. Smith ", ", **also** pp. 4--6"],
  ["cf. p. 2--4 ", ", e.g. https://example.org/path"],
  ["参见 Müller ", ", 第三章 — étude"],
];
for (const label of labels)
  for (const [prefix, suffix] of affixes) {
    const text = formatPandocCitation([
      {
        citationKey: "k",
        prefix: prefix || null,
        suffix: suffix || null,
        suppressAuthor: false,
        locator: { label, value: "12" },
      },
    ]);
    const result = await official({ from: MARKDOWN_READER, to: "json" }, text);
    const [block] = JSON.parse(result.stdout).blocks;
    deepStrictEqual(readWrittenCitation(text), block.c[0].c[0], text);
  }
console.log(labels.size * affixes.length, "written citations matched Pandoc");
const inputs = new Map();
function add(name, note) {
  if (typeof note === "string" && note.includes("@"))
    inputs.set(note, { name, note });
}
for (const path of execFileSync("git", ["ls-files", "-z"], {
  encoding: "utf8",
}).split("\0")) {
  if (
    /\.(?:[cm]?[jt]sx?|ya?ml)$/.test(path) &&
    path !== "packages/citations/src/worker/reader.ts" &&
    /markdown[+-][^"\s]*wikilinks_title_after_pipe/.test(
      readFileSync(path, "utf8"),
    )
  )
    throw new Error(`Duplicate Markdown reader in ${path}`);
  if (
    /^(?:apps|packages)\/[^/]+\/src\//.test(path) &&
    /\.tsx?$/.test(path) &&
    !/(?:\/worker\/|\/__fixtures__\/|\.(?:test|bench)\.tsx?$)/.test(path)
  ) {
    const code = readFileSync(path, "utf8");
    for (const statement of parseSync(path, code).program.body) {
      if (
        statement.type === "ImportDeclaration" &&
        statement.importKind !== "type" &&
        /\/(?:citation-reader(?:-obsidian)?\/|citation-index\/(?:scan-note|pandoc)\.ts)/.test(
          statement.source.value,
        )
      )
        throw new Error(`Window imports the citation scanner in ${path}`);
    }
    if (
      /\b(?:scanPandocCitations|scanNote|scanCitations|citationsOf|readWrittenCitation)\s*\(/.test(
        code,
      )
    )
      throw new Error(`Window calls the citation scanner in ${path}`);
  }
  if (path.endsWith(".md") && /fixture|corpus|vault|docs-walks/.test(path))
    add(path, readFileSync(path, "utf8"));
  if (
    !/^(packages\/(citations|templates|notes|plugin-kernel|query-views|annotations|e2e|scripts)|apps\/obsidian)\/.*(\.test\.tsx?|__fixtures__.*\.ts|__mocks__.*\.ts|walk\.ts|e2e\.ts|fixture.*\.ts)$/.test(
      path,
    )
  )
    continue;
  const source = readFileSync(path, "utf8");
  if (!source.includes("@")) continue;
  new Visitor({
    Literal(node) {
      if (
        !source.slice(Math.max(0, node.start - 8), node.start).includes("from ")
      )
        add(path, node.value);
    },
    TemplateLiteral(node) {
      add(path, node.quasis.map((q) => q.value.cooked).join("X"));
    },
  }).visit(parseSync(path, source).program);
}
for (const { name, note } of [
  ...BROKEN,
  ...generated({ perClass: 300, seed: 20261230 }),
])
  add(name, note);
for (const note of [
  '[see [text]{#ref .blue lang=en} and [link](url "title"){.link} @key, pp. 2-3]',
  "[see `x`{.js} `y`{=html} $z$ $$u$$ @key]",
  "[see [^n] @key]\n\n[^n]: First paragraph.\n\n    Second *paragraph*.",
  "[see [@inner, p. 2] @outer, “also”] @next",
  '[see [link][id] @K]\n\n[id]: url "title" {.ref}',
  "@smith. Text",
  "https://medium.com/@user/x",
  "% [@title]\n",
  "---\ntitle: [@y]\n---",
  "a       b\n-----   -----\n[@a     @b]\n",
  "-----   -----\n[@a     @b]\n-----   -----",
  " +-----+-----+\n | [@a | @b] |\n +-----+-----+",
])
  add("extensions", note);
for (const body of [
  "1. foo\n    2. bar",
  "- foo\n    - bar",
  "~~~js\n    hi\n    ~~~",
  "# Head",
  "<pre>hi</pre>",
  "> quote",
  "A|B\n    -|-\n    1|2",
  "Term\n    :   definition",
  "First.\n\n    # Header",
  "::: red\n    x\n    :::",
  "First.\n\n        hi",
  "First.\n\n    - a\n    - b",
  "<p>text</p>",
  "\\begin{eq}hi\\end{eq}",
])
  add("footnote blocks", `[see [^n] @k]\n\n[^n]: ${body}`);
const scan = (texts) =>
  texts.map((text) =>
    scanCitations(text, readerOptions).map((g) => ({
      ...g,
      items: g.items.map((i) => {
        const citation = pandocCitation(i);
        return {
          ...i,
          citation,
          prefix: { inlines: citation.citationPrefix },
          suffix: { inlines: citation.citationSuffix },
        };
      }),
    })),
  );
const results = await compare({ input: "mapped", scan }, [...inputs.values()]);
const wrong = results.filter((r) => r.diffs.length);
console.log(wrong.length, "differences in", results.length, "inputs");
for (const r of wrong.slice(0, 30))
  console.log(
    r.name,
    JSON.stringify(r.note).slice(0, 150),
    JSON.stringify(r.diffs).slice(0, 300),
  );
if (wrong.length > 0) process.exitCode = 1;
