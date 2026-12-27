#!/usr/bin/env node

import type { WrongKind } from "#pdf-search-recall/judge";
import type { Cell, Query } from "#pdf-search-recall/queries";
import type { Side } from "#pdf-search-recall/sides";
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import { resultJudge, WRONG_KINDS } from "#pdf-search-recall/judge";
import { readLabels } from "#pdf-search-recall/labels";
import { sampleQueries } from "#pdf-search-recall/queries";
import { withoutStructure, withStructure } from "#pdf-search-recall/sides";

const callerDir = process.env.INIT_CWD ?? process.cwd();

const FORMS = {
  phrase: ({ text }: Query) => ({ search: `"${text}"`, parts: [text] }),
  words: ({ text }: Query) => {
    const search = text.replaceAll(/[^\p{L}\p{M}\p{N}'’‐‑-]+/gu, " ").trim();
    return { search, parts: search.split(" ") };
  },
  "one word": ({ longestWord }: Query) => ({
    search: longestWord,
    parts: [longestWord],
  }),
} as const;

type Form = keyof typeof FORMS;
const FORM_NAMES = Object.keys(FORMS) as Form[];

const FIRST_RESULTS = 20;

interface Answer {
  readonly found: boolean;
  readonly results: number;
  readonly wrong: Readonly<Record<WrongKind, number>>;
  readonly wrongInFirst: number;
}

type SideName = "on" | "off";

interface Row {
  readonly query: Query;
  readonly form: Form;
  readonly answers: Readonly<Record<SideName, Answer>>;
}

const { labels, excluded, out, details, seed, most, records, hidden, control } =
  await yargs(hideBin(process.argv))
    .scriptName("pnpm --filter @zotlit/scripts pdf-search-recall")
    .command(
      "$0 <labels> <excluded>",
      "Searches body sentences of labelled PDFs in the page index of the product and in the same index without the page structure, and compares what each finds.",
    )
    .positional("labels", {
      type: "string",
      demandOption: true,
      describe:
        "The archive of the corpus development/multilingual-20261226 of zotlit-models. The script reads its first evaluation panel",
    })
    .positional("excluded", {
      type: "string",
      demandOption: true,
      describe:
        "A text file with the code of each PDF of a corpus that must stay unread, one on each line. The script drops these PDFs",
    })
    .options({
      out: { type: "string", describe: "Write the tables to this file too" },
      details: {
        type: "string",
        describe:
          "A TSV file with one row for each query, to compare two builds query by query. It has places, not text",
      },
      seed: {
        type: "string",
        default: "2.3.0",
        describe: "Another text takes other queries",
      },
      most: {
        type: "number",
        default: 100,
        describe: "The most queries of a stratum in one language",
      },
      records: {
        type: "string",
        describe:
          "A folder with <code>.json records of the same PDFs from a newer extractor, with the same lines",
      },
      hidden: {
        type: "string",
        describe:
          'A JSON file with the lines that the page does not show: { "<code>": [[page index, line index], …] }',
      },
      control: {
        choices: ["no structure", "product"] as const,
        default: "no structure" as const,
        describe:
          "The other side. With product both sides are the same, so each difference must be 0",
      },
    })
    .strict()
    .version(false)
    .parse();

const fromCaller = (path: string | undefined) =>
  path === undefined ? undefined : resolve(callerDir, path);

const pdfs = readLabels(resolve(callerDir, labels), {
  excluded: resolve(callerDir, excluded),
  records: fromCaller(records),
  hidden: fromCaller(hidden),
});
const cells = sampleQueries(pdfs, { seed, most });
const judge = resultJudge(pdfs);

async function answerOf(side: Side, query: Query, form: Form): Promise<Answer> {
  const { search, parts } = FORMS[form](query);
  const results = await side.search(search);
  const kinds = results.map((result) => judge(result, parts));
  return {
    found: results.some(
      ({ code, page }) => code === query.code && query.pages.includes(page),
    ),
    results: results.length,
    wrong: Object.fromEntries(
      WRONG_KINDS.map((kind) => [
        kind,
        kinds.filter((other) => other === kind).length,
      ]),
    ) as Record<WrongKind, number>,
    wrongInFirst: kinds.slice(0, FIRST_RESULTS).filter((kind) => kind !== null)
      .length,
  };
}

async function searchAll(): Promise<Row[]> {
  using on = withStructure(pdfs);
  using off =
    control === "product" ? withStructure(pdfs) : withoutStructure(pdfs);
  const rows: Row[] = [];
  for (const query of cells.flatMap(({ queries }) => queries))
    for (const form of FORM_NAMES) {
      rows.push({
        query,
        form,
        answers: {
          on: await answerOf(on, query, form),
          off: await answerOf(off, query, form),
        },
      });
    }
  return rows;
}

const rows = await searchAll();
const sum = (
  own: readonly Row[],
  side: SideName,
  of: (answer: Answer) => number,
) => own.reduce((total, { answers }) => total + of(answers[side]), 0);

type TableLine = readonly (string | number)[];
const table = (head: TableLine, lines: readonly TableLine[]) =>
  [head, head.map(() => "---"), ...lines]
    .map((cellsOfLine) => `| ${cellsOfLine.join(" | ")} |`)
    .join("\n");

const share = (part: number, whole: number) =>
  `${((100 * part) / whole).toFixed(1)}%`;

function recallOf(own: readonly Row[], form: Form): TableLine {
  const ofForm = own.filter((row) => row.form === form);
  const [on, off] = (["on", "off"] as const).map((side) =>
    sum(ofForm, side, ({ found }) => Number(found)),
  ) as [number, number];
  const lost = ofForm.filter(
    ({ answers }) => answers.off.found && !answers.on.found,
  ).length;
  return [share(on, ofForm.length), share(off, ofForm.length), on - off, lost];
}

const GROUPS: readonly {
  readonly name: TableLine;
  readonly cells: readonly Cell[];
}[] = [
  ...cells.map((cell) => ({
    name: [cell.stratum, cell.language],
    cells: [cell],
  })),
  ...[...Map.groupBy(cells, ({ language }) => language)].map(
    ([language, own]) => ({ name: ["all", language], cells: own }),
  ),
  { name: ["all", "all"], cells },
];

const rowsOf = (own: readonly Cell[]) =>
  rows.filter(({ query }) =>
    own.some(({ queries }) => queries.includes(query)),
  );

const recallTable = table(
  [
    "Stratum",
    "Language",
    "Candidates",
    "Queries",
    ...(["phrase", "words"] as const).flatMap((form) => [
      `${form}: on`,
      "off",
      "on − off",
      "lost",
    ]),
  ],
  GROUPS.map(({ name, cells: own }) => [
    ...name,
    own.reduce((total, { candidates }) => total + candidates, 0),
    own.reduce((total, { queries }) => total + queries.length, 0),
    ...recallOf(rowsOf(own), "phrase"),
    ...recallOf(rowsOf(own), "words"),
  ]),
);

const wrongTable = table(
  [
    "Stratum",
    "Language",
    "Results: on",
    "off",
    ...WRONG_KINDS.flatMap((kind) => [`${kind}: on`, "off"]),
    `wrong in the first ${FIRST_RESULTS}: on`,
    "off",
  ],
  GROUPS.map(({ name, cells: own }) => {
    const ownRows = rowsOf(own);
    const both = (of: (answer: Answer) => number) => [
      sum(ownRows, "on", of),
      sum(ownRows, "off", of),
    ];
    return [
      ...name,
      ...both(({ results }) => results),
      ...WRONG_KINDS.flatMap((kind) => both(({ wrong }) => wrong[kind])),
      ...both(({ wrongInFirst }) => wrongInFirst),
    ];
  }),
);

const sample = createHash("sha256")
  .update(
    cells.flatMap(({ queries }) => queries.map(({ id }) => id)).join("\n"),
  )
  .digest("hex")
  .slice(0, 12);
const pageCount = pdfs.reduce((total, { pages }) => total + pages.length, 0);
const report = `${pdfs.length} PDFs, ${pageCount} pages, seed ${seed}, sample ${sample}. "on" is the product, "off" is ${control === "product" ? "the product again" : "the same index with no line left out and no text over a page end"}.

### Recall: a page of the sentence is a result

"lost" counts the queries that only "off" finds.

${recallTable}

### Results that have the words only in a running head or foot, in the references or in hidden text

The sum of the three forms: phrase, words, and the longest word alone. "other" counts results whose words the labels do not have on that page.

${wrongTable}
`;
process.stdout.write(report);
if (out !== undefined) await writeFile(resolve(callerDir, out), report);
if (details !== undefined) {
  const columns = (["on", "off"] as const).flatMap((side) =>
    ["found", "results", ...WRONG_KINDS, "wrong in the first"].map(
      (name) => `${name}: ${side}`,
    ),
  );
  const lines = [
    ["place", "language", "pages", "form", ...columns],
    ...rows.map(({ query, form, answers }) => [
      query.id,
      query.language,
      query.pages.length,
      form,
      ...[answers.on, answers.off].flatMap(
        ({ found, results, wrong, wrongInFirst }) => [
          Number(found),
          results,
          ...WRONG_KINDS.map((kind) => wrong[kind]),
          wrongInFirst,
        ],
      ),
    ]),
  ];
  await writeFile(
    resolve(callerDir, details),
    lines.map((line) => `${line.join("\t")}\n`).join(""),
  );
}
