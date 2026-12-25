import type {
  SearchCli,
  SearchCliOptions,
} from "#__fixtures__/item-query/search-cli.ts";
import type { SearchDatabase } from "#__fixtures__/item-query/search-scenario.ts";
import { describe, expect, layer } from "@effect/vitest";
import { Context, Effect, Layer } from "effect";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CliData } from "obsidian";
import { afterAll } from "vitest";

import { anyOf } from "@zotlit/shared/__fixtures__/matchers";
import {
  layerAbsentItemSearch,
  layerFullTextItemSearch,
} from "@zotlit/zotero-reads/worker/item-search.ts";

import { searchCli } from "#__fixtures__/item-query/search-cli.ts";
import {
  FIXTURE_LIBRARY,
  holdUnitBuild,
  openSearchDatabase,
} from "#__fixtures__/item-query/search-scenario.ts";

class Scenario extends Context.Service<
  Scenario,
  { readonly database: SearchDatabase; readonly run: SearchCli }
>()("zotlit/query-views/SearchWarningsScenario") {}

const scenario = (
  options?: SearchCliOptions,
  prepare?: (database: SearchDatabase) => void,
) =>
  Layer.effect(Scenario)(
    Effect.gen(function* () {
      const database = yield* Effect.acquireDisposable(
        Effect.sync(() => {
          const opened = openSearchDatabase();
          prepare?.(opened);
          return opened;
        }),
      );
      return { database, run: yield* searchCli(database.db, options) };
    }),
  );

interface Warning {
  readonly code: string;
  readonly severity: string;
  readonly message: string;
  readonly hint: string;
  readonly report: readonly string[];
  readonly location?: object;
  readonly found: string;
  readonly expected: readonly string[];
}

const answerOf = (params: CliData) =>
  Effect.flatMap(Effect.service(Scenario), ({ run }) =>
    Effect.map(
      run(params),
      (text) =>
        JSON.parse(text) as {
          readonly ok: boolean;
          readonly warnings: readonly Warning[];
          readonly file?: object;
          readonly rows?: readonly unknown[];
        },
    ),
  );

const said = ({ code, message, hint }: Warning) => ({ code, message, hint });

const warningsOf = (params: CliData) =>
  Effect.map(answerOf(params), ({ warnings }) => {
    for (const warning of warnings)
      expect(warning).toMatchObject({
        severity: "warning",
        report: [warning.message, warning.hint],
        location: { argument: "search" },
      });
    return warnings.map(said);
  });

const CUT_UNITS = {
  code: "search-incomplete",
  message:
    "The annotation, note and abstract index can have more matches than this search read, so rows can be missing.",
  hint: "No correction. The results can be incomplete.",
};

const exports = mkdtempSync(join(tmpdir(), "zotlit-search-warnings-"));
afterAll(() => rmSync(exports, { recursive: true, force: true }));

const skip =
  FIXTURE_LIBRARY === null
    ? ` (skipped: packages/search-tokenizer/libraries has no library for ${process.platform} ${process.arch})`
    : "";

describe.skipIf(FIXTURE_LIBRARY === null)(
  `the Query Warnings of a search of zotlit:query${skip}`,
  () => {
    layer(scenario(), { timeout: 60_000 })((it) => {
      it.effect(
        "says that a source with no text of the PDFs cannot tell who cites a paper, and marks a paper that no Target Library has",
        () =>
          Effect.gen(function* () {
            const warnings = yield* warningsOf({
              search: "cites:BK2MNTH2 -citedby:nobody2020",
            });
            expect(warnings).toEqual([
              {
                code: "search-incomplete",
                message:
                  "cites: and citedby: need the text of the PDFs, which ZotLit reads on a computer. The library that answered has none, so the search cannot tell which papers cite another.",
                hint: "No correction. The results can be incomplete.",
              },
              {
                code: "unknown-search-value",
                message:
                  'No Target Library has a paper with the citation key or item key "nobody2020", so -citedby:nobody2020 removes no row.',
                hint: "No correction. The host could not verify a change to search.",
              },
            ]);
          }),
      );

      it.effect(
        "says that a source with no text of the PDFs cannot count who cites a paper",
        () =>
          Effect.gen(function* () {
            const { warnings } = yield* answerOf({ sort: "-citingPaperCount" });
            expect(warnings.map(said)).toEqual([
              {
                code: "search-incomplete",
                message:
                  "citingPaperCount needs the text of the PDFs, which ZotLit reads on a computer. The library that answered has none, so the field is null in each row.",
                hint: "No correction. The results can be incomplete.",
              },
            ]);
          }),
      );

      it.effect(
        "marks each condition with a value that no Target Library has or that Zotero does not know, and what it does to the rows",
        () =>
          Effect.gen(function* () {
            const answer = yield* answerOf({
              search:
                'sampling tag:nowhere -collection:"Lost Shelf" type:novel color:pink',
              fields: "[]",
            });
            expect(
              answer.warnings.map(({ code, message, hint, found }) => ({
                code,
                message,
                hint,
                found,
              })),
            ).toEqual([
              {
                code: "unknown-search-value",
                message:
                  'No Target Library has the tag "nowhere", so tag:nowhere holds for no row.',
                hint: "No correction. The host could not verify a change to search.",
                found: "nowhere",
              },
              {
                code: "unknown-search-value",
                message:
                  'No Target Library has the collection "Lost Shelf", so -collection:"Lost Shelf" removes no row.',
                hint: "No correction. The host could not verify a change to search.",
                found: "Lost Shelf",
              },
              {
                code: "unknown-search-value",
                message:
                  'Zotero has no item type "novel", so type:novel holds for no row.',
                hint: "No correction. The host could not verify a change to search.",
                found: "novel",
              },
              {
                code: "unknown-search-value",
                message:
                  'ZotLit has no color named "pink", so color:pink holds for no row.',
                hint: "No correction. The host could not verify a change to search.",
                found: "pink",
              },
            ]);
            expect(
              answer.warnings.map(({ expected }) => expected.length > 0),
            ).toEqual([false, false, true, true]);
            expect(answer.warnings[2]!.expected).toContain("journalArticle");
            expect(answer.warnings[3]!.expected).toEqual([
              "yellow",
              "red",
              "green",
              "blue",
              "purple",
              "magenta",
              "orange",
              "gray",
              "plum",
            ]);
          }),
      );

      it.effect(
        "marks an author that no creator has when the answer has no row, and no author of an OR group when it has rows",
        () =>
          Effect.gen(function* () {
            const none = yield* warningsOf({
              search: "author:Nobody sampling",
            });
            const rows = yield* answerOf({
              search: "(author:Lovelace OR author:Nobody) exact",
            });
            expect({ none, rows: rows.warnings }).toEqual({
              none: [
                {
                  code: "unknown-search-value",
                  message:
                    'No Target Library has a creator named "Nobody", so author:Nobody holds for no row.',
                  hint: "No correction. The host could not verify a change to search.",
                },
              ],
              rows: [],
            });
          }),
      );

      it.effect(
        "tells how the search reads each operator word, each operator sign and an OR with no term on one side",
        () =>
          Effect.map(
            warningsOf({ search: "sampling AND review NOT bias || draw OR" }),
            (warnings) =>
              expect(warnings).toEqual([
                {
                  code: "search-hint",
                  message:
                    "The search reads AND as a word to find, not as an operator.",
                  hint: "No correction. The host could not verify a change to search.",
                },
                {
                  code: "search-hint",
                  message:
                    "The search reads NOT as a word to find, not as an operator.",
                  hint: "No correction. The host could not verify a change to search.",
                },
                {
                  code: "search-hint",
                  message:
                    "The search reads || as punctuation, not as an operator.",
                  hint: "No correction. The host could not verify a change to search.",
                },
                {
                  code: "search-hint",
                  message:
                    "The search reads an OR with no word or condition on one side as nothing.",
                  hint: "No correction. The host could not verify a change to search.",
                },
              ]),
          ),
      );

      it.effect(
        "says that a search of more words than the index reads is cut, and how to shorten it",
        () =>
          Effect.map(
            warningsOf({
              from: "annotations",
              search:
                "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen sampling",
            }),
            (warnings) =>
              expect(warnings).toEqual([
                {
                  code: "search-incomplete",
                  message:
                    "The search has 17 words, and the annotation, note and abstract index reads only the first 16, so the rows can differ from the rows of all the words.",
                  hint: "No correction. The results can be incomplete.",
                },
              ]),
          ),
      );

      it.effect(
        "says that a search with a phrase of more words than the index reads is cut, and how to shorten it",
        () =>
          Effect.map(
            warningsOf({
              from: "annotations",
              search:
                '"one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen sampling"',
            }),
            (warnings) =>
              expect(warnings).toEqual([
                {
                  code: "search-incomplete",
                  message:
                    "A phrase of the search has more than 12 words, and the annotation, note and abstract index reads only its first 12, so the rows can differ from the rows of the whole phrase.",
                  hint: "No correction. The results can be incomplete.",
                },
              ]),
          ),
      );
    });

    layer(
      scenario({
        itemSearch: layerFullTextItemSearch({ slipTerms: 8, unitWindow: 1 }),
      }),
      { timeout: 60_000 },
    )((it) => {
      it.effect(
        "gives the warnings in the answer of an export and in its file",
        () =>
          Effect.gen(function* () {
            const path = join(exports, "a.json");
            const receipt = yield* answerOf({
              search: "研究方法",
              limit: "all",
              output: path,
              format: "json",
            });
            expect({
              file: receipt.file,
              warnings: receipt.warnings.map(said),
            }).toEqual({
              file: { path, bytes: anyOf(Number), format: "json" },
              warnings: [CUT_UNITS],
            });
            const written = JSON.parse(readFileSync(path, "utf8")) as {
              readonly warnings: readonly Warning[];
            };
            expect(written.warnings.map(said)).toEqual([CUT_UNITS]);
          }),
      );
    });

    layer(
      scenario(
        { itemIndex: { _tag: "Building", done: 3, total: 9 } },
        ({ sqlite }) => holdUnitBuild(sqlite, 13),
      ),
      { timeout: 60_000 },
    )((it) => {
      it.effect(
        "says how far each index that builds is, that the same call gives the full answer later, and when to run it",
        () =>
          Effect.gen(function* () {
            const { database } = yield* Scenario;
            const count = (sql: string) =>
              (database.sqlite.prepare(sql).get() as { count: number }).count;
            const done = count(
              "select count(*) as count from items where itemID <= 13",
            );
            const total = count("select count(*) as count from items");
            const building = (name: string, of: string) => ({
              code: "search-incomplete",
              message: `ZotLit builds ${name} now: ${of} records are in it. The rows come only from the records in it, and the same call gives the full answer when the index is complete.`,
              hint: "No correction. The results can be incomplete.",
            });
            const warnings = yield* warningsOf({ search: "sampling" });
            expect(warnings).toEqual([
              building("the paper index", "3 of 9"),
              building(
                "the annotation, note and abstract index",
                `${done} of ${total}`,
              ),
            ]);
          }),
      );
    });

    layer(
      scenario({
        itemIndex: { _tag: "Incomplete", problem: "The last update failed." },
      }),
      {
        timeout: 60_000,
      },
    )((it) => {
      const updating = {
        code: "search-incomplete",
        message:
          "The annotation, note and abstract index can lack the latest changes of the library, so a later run can find more.",
        hint: "No correction. The results can be incomplete.",
      };

      it.effect(
        "says that an index whose last update failed can lack the latest changes, and that the search cannot read an index that is not complete",
        () =>
          Effect.map(
            warningsOf({ from: "items", search: "sampling" }),
            (said) =>
              expect(said).toEqual([
                {
                  code: "search-incomplete",
                  message:
                    "The search cannot read the paper index on this device: ZotLit could not complete the index. The rows have no match of that index.",
                  hint: "No correction. The results can be incomplete.",
                },
                updating,
              ]),
          ),
      );
    });

    layer(
      scenario({
        citations: {
          cites: [["ART2FULL", "BK2MNTH2"]],
          unread: { RPT2NDTE: "no-pdf", ALS2CNFL: "no-text" },
        },
      }),
      { timeout: 60_000 },
    )((it) => {
      it.effect.each([
        { search: "citedby:RPT2NDTE", reason: "The paper has no PDF" },
        {
          search: "citedby:ALS2CNFL",
          reason: "The PDF of the paper has no text that ZotLit read",
        },
      ])(
        "says why ZotLit cannot tell what $search finds",
        ({ search, reason }) =>
          Effect.gen(function* () {
            const warnings = yield* warningsOf({ search });
            expect(warnings).toEqual([
              {
                code: "search-incomplete",
                message: `${reason}, so ZotLit cannot tell which papers ${search} finds.`,
                hint: "No correction. The results can be incomplete.",
              },
            ]);
          }),
      );
    });

    layer(scenario({ itemSearch: layerAbsentItemSearch }), { timeout: 60_000 })(
      (it) => {
        it.effect(
          "says that the search cannot read an index on this device, and why",
          () =>
            Effect.map(
              warningsOf({ from: "annotations", search: "sampling" }),
              (warnings) =>
                expect(warnings).toEqual([
                  {
                    code: "search-incomplete",
                    message:
                      "The search cannot read the annotation, note and abstract index on this device: ZotLit Resource Pack gives no search tokenizer to this device. The rows have no match of that index.",
                    hint: "No correction. The results can be incomplete.",
                  },
                ]),
            ),
        );
      },
    );
  },
);
