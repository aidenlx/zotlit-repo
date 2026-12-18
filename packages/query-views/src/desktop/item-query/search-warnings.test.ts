import type {
  SearchCli,
  SearchCliOptions,
} from "#__fixtures__/item-query/search-cli.ts";
import type { SearchDatabase } from "#__fixtures__/item-query/search-scenario.ts";
import { describe, expect, it, layer } from "@effect/vitest";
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

import { openFixtureSearchDatabase } from "#__fixtures__/item-query/fixture-search.ts";
import { searchCli } from "#__fixtures__/item-query/search-cli.ts";
import {
  FIXTURE_LIBRARY,
  holdUnitBuild,
  openSearchDatabase,
} from "#__fixtures__/item-query/search-scenario.ts";
import {
  QUERY_GUIDE_COMMAND,
  QUERY_VALUES_COMMAND,
} from "#worker/item-query/contract.ts";
import {
  INDEX_BUILD_WAIT,
  SEARCH_WARNING_HINTS,
} from "#worker/item-query/search-warnings.ts";

class Scenario extends Context.Service<
  Scenario,
  { readonly database: SearchDatabase; readonly run: SearchCli }
>()("zotlit/query-views/SearchWarningsScenario") {}

const scenario = (
  options?: SearchCliOptions,
  prepare?: (database: SearchDatabase) => void,
  open: () => SearchDatabase = openSearchDatabase,
) =>
  Layer.effect(Scenario)(
    Effect.gen(function* () {
      const database = yield* Effect.acquireDisposable(
        Effect.sync(() => {
          const opened = open();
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
    "The annotation, note and abstract index has more matches than this search read, so rows can be missing.",
  hint: "Narrow the search with a second word or a condition, such as year:2015..2020.",
};

const exports = mkdtempSync(join(tmpdir(), "zotlit-search-warnings-"));
afterAll(() => rmSync(exports, { recursive: true, force: true }));
let exported = 0;

const skip =
  FIXTURE_LIBRARY === null
    ? ` (skipped: packages/search-tokenizer/libraries has no library for ${process.platform} ${process.arch})`
    : "";

describe.skipIf(FIXTURE_LIBRARY === null)(
  `the Query Warnings of a search of zotlit:query${skip}`,
  () => {
    layer(scenario(), { timeout: 60_000 })((it) => {
      it.effect(
        "answers a search that each index reads in full with no warning",
        () =>
          Effect.map(warningsOf({ search: "sampling" }), (warnings) =>
            expect(warnings).toEqual([]),
          ),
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
                hint: "List the tags whose name holds a part of it: zotlit:query-values kind=tags match=<part>.",
                found: "nowhere",
              },
              {
                code: "unknown-search-value",
                message:
                  'No Target Library has the collection "Lost Shelf", so -collection:"Lost Shelf" removes no row.',
                hint: "List the collection paths that hold a part of it: zotlit:query-values kind=collections match=<part>.",
                found: "Lost Shelf",
              },
              {
                code: "unknown-search-value",
                message:
                  'Zotero has no item type "novel", so type:novel holds for no row.',
                hint: 'Use an item type of expected, or its label as Zotero shows it, such as journalArticle or "Journal Article".',
                found: "novel",
              },
              {
                code: "unknown-search-value",
                message:
                  'ZotLit has no color named "pink", so color:pink holds for no row.',
                hint: "Use a color name of expected, or a hex value, such as color:yellow or color:#ff6666.",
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
                  hint: "List the creator names that hold a part of it: zotlit:query filter='creators.filter(value.icontains(\"<part>\")).length > 0' group='creators[].fullName' fields='[]' limit=1.",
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
                  hint: "Leave out AND: a unit must hold each word of the search already. Write other logic in the filter.",
                },
                {
                  code: "search-hint",
                  message:
                    "The search reads NOT as a word to find, not as an operator.",
                  hint: "Put - before a word to exclude it, such as -survey, or write ! in the filter.",
                },
                {
                  code: "search-hint",
                  message:
                    "The search reads || as punctuation, not as an operator.",
                  hint: "Write OR in capitals between two words, such as memory OR attention, or write || in the filter.",
                },
                {
                  code: "search-hint",
                  message:
                    "The search reads an OR with no word or condition on one side as nothing.",
                  hint: "Put a word or a condition on each side of OR, such as memory OR attention.",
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
                  hint: "Use 16 words or fewer. Give the other parts as conditions, such as year:2015..2020, or in the filter.",
                },
              ]),
          ),
      );

      it.effect.each([
        '"one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen sampling"',
        "研究方法研究方法研究方法研究方法研究",
      ])(
        "says that a search with a phrase of more words than the index reads is cut, and how to shorten it: %s",
        (search) =>
          Effect.map(warningsOf({ from: "annotations", search }), (warnings) =>
            expect(warnings).toEqual([
              {
                code: "search-incomplete",
                message:
                  "A phrase of the search has more than 16 words, and the annotation, note and abstract index reads only its first 16, so the rows can differ from the rows of the whole phrase.",
                hint: "Give each phrase 16 words or fewer, and in Chinese, Japanese or Korean 16 characters or fewer.",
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
        "says that an index with more matches than one window is cut, with limit all",
        () =>
          Effect.map(
            warningsOf({ search: "研究方法", limit: "all" }),
            (warnings) => expect(warnings).toEqual([CUT_UNITS]),
          ),
      );

      it.effect.each([
        { format: "json", name: "a.json" },
        { format: "csv", name: "a.csv" },
        { format: "tsv", name: "a.tsv" },
      ])(
        "gives the warnings in the answer of an export to $format",
        ({ format, name }) =>
          Effect.gen(function* () {
            const path = join(exports, `${++exported}-${name}`);
            const receipt = yield* answerOf({
              search: "研究方法",
              limit: "all",
              output: path,
              format,
            });
            expect({
              file: receipt.file,
              warnings: receipt.warnings.map(said),
            }).toEqual({
              file: { path, bytes: anyOf(Number), format },
              warnings: [CUT_UNITS],
            });
            if (format === "json") {
              const written = JSON.parse(readFileSync(path, "utf8")) as {
                readonly warnings: readonly Warning[];
              };
              expect(written.warnings.map(said)).toEqual([CUT_UNITS]);
            }
          }),
      );
    });

    layer(
      scenario(
        {
          itemSearch: layerFullTextItemSearch({ slipTerms: 8, unitWindow: 1 }),
        },
        undefined,
        openFixtureSearchDatabase,
      ),
      { timeout: 120_000 },
    )((it) => {
      it.effect.each([
        "visualization OR electroencephalography",
        '"scientific visualization"',
        "(visualization OR electroencephalography)",
      ])(
        "names only the matches as the cause of a cut on the Fixture when no phrase has more words than the index reads: %s",
        (search) =>
          Effect.map(
            warningsOf({ from: "annotations", search, limit: "all" }),
            (warnings) => expect(warnings).toEqual([CUT_UNITS]),
          ),
      );

      it.effect(
        "names the phrase as the cause of a cut for a phrase of 17 words that an annotation of the Fixture has, and gives its row",
        () =>
          Effect.map(
            answerOf({
              from: "annotations",
              search:
                '"is able to convey a striking message at first glance chances are increased that your article will"',
              fields: "text",
            }),
            ({ rows, warnings }) =>
              expect({
                rows: rows?.length,
                warnings: warnings.map(said),
              }).toEqual({
                rows: 1,
                warnings: [
                  {
                    code: "search-incomplete",
                    message:
                      "A phrase of the search has more than 16 words, and the annotation, note and abstract index reads only its first 16, so the rows can differ from the rows of the whole phrase.",
                    hint: "Give each phrase 16 words or fewer, and in Chinese, Japanese or Korean 16 characters or fewer.",
                  },
                ],
              }),
          ),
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
              hint: `Run the same call again after ${INDEX_BUILD_WAIT}. Do not report that the library has no match while this warning is in the answer.`,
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
        hint: `Run the same call again after ${INDEX_BUILD_WAIT}: it can then find the matches of the latest changes.`,
      };

      it.effect.each([
        { from: "annotations", warnings: [updating] },
        {
          from: "items",
          warnings: [
            {
              code: "search-incomplete",
              message:
                "The search cannot read the paper index on this device: ZotLit could not complete the index. The rows have no match of that index.",
              hint: 'Ask the user to read the Search index row in the settings of ZotLit, which tells why. A filter reads the library without the index, such as title.icontains("memory").',
            },
            updating,
          ],
        },
      ])(
        "says on $from that an index whose last update failed can lack the latest changes, and that the search cannot read an index that is not complete",
        ({ from, warnings }) =>
          Effect.map(warningsOf({ from, search: "sampling" }), (said) =>
            expect(said).toEqual(warnings),
          ),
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
                    hint: 'Ask the user to read the Search index row in the settings of ZotLit, which tells why. A filter reads the library without the index, such as item.title.icontains("memory").',
                  },
                ]),
            ),
        );
      },
    );
  },
);

describe("the registered hint of unknown-search-value", () => {
  it("tells where to list tags and collections, and where to list authors, which zotlit:query-values does not list", () => {
    const hint = SEARCH_WARNING_HINTS["unknown-search-value"];
    expect(hint).toContain(QUERY_VALUES_COMMAND);
    expect(hint).toContain(`${QUERY_GUIDE_COMMAND} topic=search`);
  });
});
