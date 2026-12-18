import type { SearchCli } from "#__fixtures__/item-query/search-cli.ts";
import { describe, expect, it, layer } from "@effect/vitest";
import { Context, Effect, Layer } from "effect";

import { openScenarioDatabase } from "@zotlit/db-testing/scenario";
import { connectClient } from "@zotlit/db/client/node";
import { SEARCH_SCHEMA } from "@zotlit/item-query";
import { QUERY_DATASETS } from "@zotlit/zotero-reads/contract/query-codec.ts";
import { layerAbsentItemSearch } from "@zotlit/zotero-reads/worker/item-search.ts";

import { openFixtureSearchDatabase } from "#__fixtures__/item-query/fixture-search.ts";
import {
  guideCommands,
  unsupportedFeature,
} from "#__fixtures__/item-query/guide-commands.ts";
import { verifyCorrections } from "#__fixtures__/item-query/recovery-matrix.ts";
import { searchCli } from "#__fixtures__/item-query/search-cli.ts";
import {
  FIXTURE_LIBRARY,
  openSearchDatabase,
} from "#__fixtures__/item-query/search-scenario.ts";
import { DESCRIPTIONS, QUERY_COMMAND } from "#worker/item-query/contract.ts";
import {
  GUIDE_TOPIC_NAMES,
  guideFor,
  renderGuide,
} from "#worker/item-query/guide.ts";
import { ENGINE_CODES, WARNING_CODES } from "#worker/item-query/render.ts";
import { SEARCH_GUIDE_EXAMPLES } from "#worker/item-query/search-guide.ts";
import { SEARCH_WARNING_HINTS } from "#worker/item-query/search-warnings.ts";

class Scenario extends Context.Service<Scenario, { readonly run: SearchCli }>()(
  "zotlit/query-views/SearchGuideScenario",
) {}

const scenario = Layer.effect(Scenario)(
  Effect.gen(function* () {
    const database = yield* Effect.acquireDisposable(
      Effect.sync(openFixtureSearchDatabase),
    );
    return { run: yield* searchCli(database.db) };
  }),
);

interface Row {
  readonly indexedKey: string;
  readonly values: {
    readonly matches?: readonly {
      readonly snippet: string;
      readonly ranges: readonly (readonly [number, number])[];
    }[];
  };
}

interface Answer {
  readonly ok: boolean;
  readonly warnings: readonly unknown[];
  readonly rows?: readonly Row[];
  readonly groups?: readonly { rows: readonly Row[] }[];
  readonly diagnostic?: object;
}

const answerOf = (args: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const { run } = yield* Scenario;
    const text = yield* run(args);
    return JSON.parse(text) as Answer;
  });

const keysOf = (args: Readonly<Record<string, string>>) =>
  Effect.map(
    answerOf({ ...args, fields: "[]", limit: "all" }),
    ({ rows = [] }) => rows.map(({ indexedKey }) => indexedKey),
  );

const markedWords = (search: string) =>
  Effect.map(
    answerOf({ search, fields: "matches", limit: "all" }),
    ({ rows = [] }) =>
      rows.flatMap(({ values }) =>
        (values.matches ?? []).flatMap(({ snippet, ranges }) =>
          ranges.map(([from, to]) => snippet.slice(from, to).toLowerCase()),
        ),
      ),
  );

const CLAIMS = [
  {
    says: "tag:methodology on Annotations also gives each annotation of a file or a paper with the tag. The filter method tags.contains() tests only the tags of the row",
    shows: Effect.gen(function* () {
      const searched = yield* keysOf({
        from: "annotations",
        search: "tag:methodology",
      });
      const own = yield* keysOf({
        from: "annotations",
        filter: 'tags.contains("methodology")',
      });
      expect(searched).toEqual(expect.arrayContaining(own));
      expect(searched.length).toBeGreaterThan(own.length);
    }),
  },
  {
    says: "With no word on Items and Attachments, color with tag tests one annotation: color:blue tag:methodology needs a blue annotation that has the tag, or whose file or paper has it.",
    shows: Effect.gen(function* () {
      const searched = yield* keysOf({ search: "color:blue tag:methodology" });
      const apart = yield* keysOf({
        filter: 'hasColor("blue") && hasTag("methodology")',
      });
      expect({ searched, apart }).toEqual({
        searched: [],
        apart: ["RUGIER24"],
      });
    }),
  },
  {
    says: "-word removes each unit that holds the word, but not a unit with only a longer form: -figure keeps figures.",
    shows: Effect.gen(function* () {
      const kept = yield* keysOf({
        from: "annotations",
        search: "hard -figure",
      });
      const removed = yield* keysOf({
        from: "annotations",
        search: "hard -figures",
      });
      expect({ kept, removed }).toEqual({ kept: ["HRK7BG32"], removed: [] });
    }),
  },
  {
    says: "A value with a hyphen needs none: tag:figure-design.",
    shows: Effect.gen(function* () {
      const bare = yield* keysOf({ search: "tag:figure-design" });
      const quoted = yield* keysOf({ search: 'tag:"figure-design"' });
      expect({ bare, quoted }).toEqual({ bare: ["DMRGRART"], quoted: bare });
    }),
  },
  {
    says: "a OR -b is excluded-in-or, and a OR b -c is valid.",
    shows: Effect.gen(function* () {
      const inOr = yield* answerOf({ search: "data OR -definition" });
      const after = yield* keysOf({
        search: "data OR visualization -definition",
      });
      expect(inOr.diagnostic).toMatchObject({
        code: "invalid-search",
        form: "excluded-in-or",
      });
      expect(after.length).toBeGreaterThan(0);
    }),
  },
  {
    says: "This holds in an OR group too: (chart OR visua) finds visualization, and (visua OR chart) does not, because chart is the last word.",
    shows: Effect.gen(function* () {
      const last = yield* markedWords("(chart OR visua)");
      const first = yield* markedWords("(visua OR chart)");
      expect(last).toContain("visualization");
      expect(first.filter((word) => word.startsWith("visua"))).toEqual([]);
    }),
  },
];

const skip =
  FIXTURE_LIBRARY === null
    ? ` (skipped: packages/search-tokenizer/libraries has no library for ${process.platform} ${process.arch})`
    : "";

const runExamples = Effect.fnUntraced(function* (
  guide: string,
  run: SearchCli,
) {
  const keys: string[] = [];
  for (const { line, command, args } of guideCommands(guide)) {
    const text = yield* run(args, command);
    const answer = JSON.parse(text) as Answer;
    expect(answer, line).toMatchObject({ ok: true });
    if (command !== QUERY_COMMAND) continue;
    expect(answer.warnings, line).toEqual([]);
    const rows = answer.rows ?? answer.groups!.flatMap((group) => group.rows);
    expect(rows, line).not.toHaveLength(0);
    keys.push(`${line} => ${rows.map((row) => row.indexedKey).join(" ")}`);
  }
  return keys;
});

it.effect(
  "runs every shared example and the conditions-only examples on known records",
  () =>
    Effect.gen(function* () {
      const scenario = yield* Effect.acquireDisposable(
        Effect.sync(() =>
          openScenarioDatabase(connectClient, { annotations: true }),
        ),
      );
      scenario.sqlite.exec(`
        insert into collections (collectionName, libraryID, key) values ('Shared key', 1, 'SHAREDCL');
        insert into collectionItems (collectionID, itemID, orderIndex)
          select last_insert_rowid(), itemID, 0 from items where key = 'ART2FULL' and libraryID = 1;
        insert into itemDataValues (value) values ('rougierTenSimpleRules2014');
        insert into itemData (itemID, fieldID, valueID)
          select itemID, fieldID, last_insert_rowid() from items, fieldsCombined
          where key = 'ART2FULL' and libraryID = 1 and fieldName = 'citationKey';
        update itemDataValues set value = 'Exact Model' where value = 'Exact Matching in Literature Review';
        update itemDataValues set value = 'Earlier Model' where value = 'Methods for Everyone';
        update itemDataValues set value = '1990-00-00 1990' where value = '2019-11-00 November 2019';
      `);
      const run = yield* searchCli(scenario.db, {
        itemSearch: layerAbsentItemSearch,
        wordSearch: "none",
      });
      const conditions = guideFor({ wordSearch: "none" });
      const shared = (render: typeof renderGuide) =>
        render(null).replace(render("search"), "");
      const commands = (text: string) => [...guideCommands(text)];
      const plugin = shared(renderGuide);
      const cloud = commands(shared(conditions));
      expect(cloud.length).toBeGreaterThan(30);
      const commonKeys = yield* runExamples(plugin, run);
      const cloudKeys = yield* runExamples(shared(conditions), run);
      expect(cloudKeys).toMatchSnapshot("cloud commands");
      const searchKeys = yield* runExamples(conditions("search"), run);
      expect(commonKeys).toMatchSnapshot("shared commands");
      expect(searchKeys).toMatchSnapshot("conditions and title filters");
    }),
);

it.effect.each(["index", "none"] as const)(
  "gives supported recovery actions for %s",
  (wordSearch) =>
    Effect.gen(function* () {
      const scenario = yield* Effect.acquireDisposable(
        Effect.sync(() => openScenarioDatabase(connectClient)),
      );
      const run = yield* searchCli(scenario.db, {
        wordSearch,
        itemSearch: layerAbsentItemSearch,
      });
      const requests: Record<string, string>[] = [
        { search: "" },
        { search: "-model" },
        { search: "type:book -model" },
        { search: "model OR type:book" },
        { search: "type:book OR year:2020" },
        { search: "a OR -b" },
        { search: "(a OR b c)" },
        { search: "(a OR (b OR c))" },
        { search: "-(a OR b)" },
        { fields: "matches" },
        { fields: "title,matchCount", search: "type:book" },
        { fields: "matches[].snippet" },
        { group: "matches" },
        { sort: "matchCount" },
        { sort: "relevance" },
        { filter: 'match.colorName == "red"' },
        { filter: "matches == null" },
      ];
      const forms = new Set<string>();
      const actions = new Set<string>();
      for (const args of requests) {
        const text = yield* run(args);
        const { diagnostic } = JSON.parse(text) as {
          diagnostic: { form?: string; hint: string; report: string[] };
        };
        expect(diagnostic, JSON.stringify(args)).toBeDefined();
        if (diagnostic.form) {
          if (diagnostic.form === "two-keys") {
            expect(diagnostic.hint).toContain("same key");
            expect(diagnostic.report.join(" ")).not.toContain("two-keys");
          }
          forms.add(diagnostic.form);
          actions.add(diagnostic.hint);
        }
        expect(diagnostic.report.at(-1)).toBe(diagnostic.hint);
        expect(
          unsupportedFeature(wordSearch, diagnostic.report.join(" ")),
          JSON.stringify(args),
        ).toBeUndefined();
      }
      expect(forms).toEqual(new Set(SEARCH_SCHEMA.forms));
      expect(actions.size).toBe(forms.size);
    }),
);

it.each([
  "Try prefix search with visua to find visualization",
  "Search by word prefix",
  "Use full-text search",
  "Find a phrase",
  "Search by relevance",
  "Read search.terms and search.indexes",
  "Request matches, matchCount and snippets",
  "Use match.tags.contains()",
])("detects advice that needs an index: %s", (text) => {
  expect(unsupportedFeature("none", text)).toBeDefined();
});

const operators = [
  ["AND", null],
  ["&&", "type:journalArticle year:2019"],
  ["NOT", null],
  ["|", "type:journalArticle OR type:book"],
  ["||", "type:journalArticle OR type:book"],
  ["OR", "type:journalArticle"],
] as const;

interface Advice {
  code: string;
  message: string;
  hint: string;
  report: string[];
  suggestions: string[];
}

it.effect.each(["index", "none"] as const)(
  "runs corrections for every dataset with wordSearch=%s",
  (wordSearch) =>
    Effect.gen(function* () {
      const scenario = yield* Effect.acquireDisposable(
        Effect.sync(() =>
          openScenarioDatabase(connectClient, { annotations: true }),
        ),
      );
      const run = yield* searchCli(scenario.db, {
        wordSearch,
        itemSearch: layerAbsentItemSearch,
      });
      const query = Effect.fnUntraced(function* (args: Record<string, string>) {
        const text = yield* run(args);
        return JSON.parse(text) as {
          ok: boolean;
          diagnostic?: Advice;
          warnings: Advice[];
          rows: Row[];
        };
      });
      for (const from of QUERY_DATASETS) {
        const search = "type:journalArticle";
        const retry = Effect.fnUntraced(function* (
          args: Record<string, string>,
          suggestion: string,
          expected: Record<string, string>,
        ) {
          const [command] = guideCommands(
            `obsidian zotlit:query ${suggestion}`,
          );
          const corrected = { ...args, ...command!.args };
          const result = yield* query(corrected);
          expect(result, JSON.stringify(corrected)).toMatchObject({
            ok: true,
            warnings: [],
          });
          const reference = yield* query({ from, ...expected });
          expect(
            result.rows.map((row) => row.indexedKey),
            JSON.stringify(corrected),
          ).toEqual(reference.rows.map((row) => row.indexedKey));
        });
        for (const [operator, fixed] of operators) {
          const right =
            operator === "OR"
              ? ""
              : operator.startsWith("|")
                ? " type:book"
                : " year:2019";
          const args = { from, search: `${search} ${operator}${right}` };
          const { warnings } = yield* query(args);
          const hint = warnings.find((w) => w.code === "search-hint")!;
          if (fixed === null) {
            expect(hint.suggestions).toEqual([]);
            continue;
          }
          expect(hint.suggestions).toHaveLength(1);
          expect(hint.hint).toContain(hint.suggestions[0]);
          for (const suggestion of hint.suggestions)
            yield* retry(args, suggestion, { search: fixed });
        }
        const mixed = yield* query({
          from,
          search: "type:book OR year:2019",
          fields: "formula.x,matches,matchCount",
          sort: "relevance",
          formulas: '{"x":"match.colorName"}',
        });
        const report = mixed.diagnostic!.report.join(" ");
        for (const label of [
          "search",
          "formula",
          "fields[1]",
          "fields[2]",
          "sort[0]",
        ])
          expect(report).toContain(label);
        expect(mixed.diagnostic!.suggestions).toEqual([]);
        expect(unsupportedFeature(wordSearch, report)).toBeUndefined();
        const repeated = yield* query({
          from,
          search: "tag:absent tag:absent",
        });
        expect(repeated.warnings).toHaveLength(1);
        const badFields = from === "annotations" ? "title" : "tytle";
        const cases = [
          ...SEARCH_SCHEMA.fields.map(({ path }) => ({
            fields: `${badFields},${path}`,
          })),
          ...SEARCH_SCHEMA.sort.flatMap(({ field }) => [
            { sort: `tytle,${field}` },
            {
              sort: JSON.stringify([
                { field: "key", direction: "des" },
                { field, direction: "asc" },
              ]),
            },
          ]),
          {
            fields: `${badFields},matches,matchCount`,
            sort: "tytle,relevance",
          },
        ];
        for (const params of cases) {
          const args = { from, search, ...params };
          const { diagnostic } = yield* query(args);
          const report = diagnostic!.report.join(" ");
          for (const key of Object.keys(params)) {
            expect(report, JSON.stringify(args)).toContain(`${key}[1]`);
          }
          if ("fields" in params && "sort" in params)
            expect(report).toContain("fields[2]");
          expect(diagnostic!.suggestions.length).toBeGreaterThan(0);
          for (const suggestion of diagnostic!.suggestions) {
            expect(unsupportedFeature(wordSearch, suggestion)).toBeUndefined();
            yield* retry(args, suggestion, {
              search,
              ...("sort" in params
                ? {
                    sort: params.sort.startsWith("[")
                      ? "-key"
                      : from === "annotations"
                        ? "item.title"
                        : "title",
                  }
                : {}),
            });
          }
        }
        const { diagnostic } = yield* query({
          from,
          fields: "formula.x",
          formulas: '{"x":"match.colorName"}',
        });
        expect(diagnostic!.message).toBe(
          'Formula "x" cannot read a search match.',
        );
        expect(diagnostic!.hint).toMatch(/formula/iu);
        expect(diagnostic!.hint).not.toMatch(/filter/iu);
        if (wordSearch === "none") {
          const { warnings } = yield* query({ from, search: "Exact" });
          expect(warnings).toHaveLength(1);
          const filter =
            from === "annotations"
              ? 'item.title.icontains("Exact")'
              : 'title.icontains("Exact")';
          expect(warnings[0]!.hint).toContain(filter);
          yield* retry({ from }, warnings[0]!.suggestions[0]!, { filter });
        }
      }
    }),
);

describe("the search topic of zotlit:query-guide", () => {
  it("is a topic of the guide, after filter", () => {
    expect(GUIDE_TOPIC_NAMES.slice(0, 3)).toEqual([
      "datasets",
      "filter",
      "search",
    ]);
    expect(renderGuide("search").startsWith("SEARCH\n")).toBe(true);
  });

  it("wraps each line of its prose at 76 columns, as the paragraphs that it wraps itself", () => {
    expect(
      renderGuide("search")
        .split("\n")
        .filter((line) => !/^ +obsidian /.test(line) && line.length > 76),
    ).toEqual([]);
  });

  it("names in ERRORS each form of the search that the engine does not read", () => {
    const errors = renderGuide("search")
      .split("\nERRORS\n")[1]!
      .split("\n\n")[0]!;
    expect(
      SEARCH_SCHEMA.forms.filter((form) => !errors.includes(`(${form})`)),
    ).toEqual([]);
  });

  it("tells what a snippet holds as the schema tells it: characters of the field, and … at each side that is cut", () => {
    const snippet =
      "200 characters of the field at most, with … at each side that is cut";
    expect(
      SEARCH_SCHEMA.fields.flatMap((field) =>
        field.element ? [field.element.snippet] : [],
      ),
    ).toEqual([`string of ${snippet}`]);
    expect(renderGuide("search").replaceAll(/\s+/g, " ")).toContain(
      `snippet (${snippet})`,
    );
  });

  it("shows each example where a shell passes it through unchanged", () => {
    expect(
      SEARCH_GUIDE_EXAMPLES.flatMap((example) => Object.values(example)).filter(
        (value) => value.includes("'"),
      ),
    ).toEqual([]);
  });
});

describe.skipIf(FIXTURE_LIBRARY === null)(
  `the examples of the search topic on the Fixture with search indexes${skip}`,
  () => {
    layer(scenario, { timeout: 60_000 })((it) => {
      it.effect(
        "replays the recovery matrix on the indexed library",
        () =>
          Effect.flatMap(Scenario, ({ run }) =>
            verifyCorrections("index", run),
          ),
        60_000,
      );

      it.effect("each printed search example returns the expected keys", () =>
        Effect.gen(function* () {
          const { run } = yield* Scenario;
          const keys = yield* runExamples(renderGuide("search"), run);
          expect(keys).toMatchSnapshot("indexed search");
        }),
      );

      it.effect.each(CLAIMS)(
        "shows each result that the guide states: $says",
        ({ says, shows }) =>
          Effect.gen(function* () {
            expect(renderGuide("search").replaceAll(/\s+/g, " ")).toContain(
              says,
            );
            yield* shows;
          }),
      );
    });
  },
);

it.each(["index", "none"] as const)(
  "lists every registered error and warning in the %s results guide",
  (wordSearch) => {
    const results = guideFor({ wordSearch })("results");
    expect(results).toContain(
      "Each report starts with message and ends with hint.",
    );
    const codes = Object.keys({
      ...DESCRIPTIONS,
      ...ENGINE_CODES,
      ...WARNING_CODES,
      ...SEARCH_WARNING_HINTS,
    });
    if (wordSearch === "none") codes.push("internal-error");
    for (const code of codes) {
      const pluginOnly = ["output-error"].includes(code);
      expect(results.includes(`  ${code}:`), code).toBe(
        wordSearch === "index" || !pluginOnly,
      );
    }
  },
);

function generatedSearchDatabase() {
  const db = openSearchDatabase();
  db.sqlite.exec(`
    insert or ignore into itemDataValues(value) values ('2014-00-00 2014'), ('2019-00-00 2019');
    insert into tags(name) values ('case study'), ('case  study'), ('case   study');
    insert into itemTags(itemID, tagID, type)
      select itemID, tagID, 0 from items join tags on name = case key
        when 'BK2MNTH2' then 'case study'
        when 'CNF2TEXT' then 'case  study'
        when 'RPT2NDTE' then 'case   study' end;
    update itemAnnotations set color = case itemID % 2 when 0 then '#ffd400' else '#ff6666' end;
    update itemData set valueID = (
      select valueID from itemDataValues
      where value = case itemID % 2 when 0 then '2014-00-00 2014' else '2019-00-00 2019' end
    ) where fieldID in (select fieldID from fieldsCombined where fieldName = 'date');
  `);
  return db;
}

describe.skipIf(FIXTURE_LIBRARY === null)("operator corrections", () => {
  it.effect.each([
    { name: "Fixture", open: openFixtureSearchDatabase },
    { name: "generated library", open: generatedSearchDatabase },
  ])(
    "preserves the matching keys on the $name",
    ({ open }) =>
      Effect.gen(function* () {
        const db = yield* Effect.acquireDisposable(Effect.sync(open));
        for (const wordSearch of ["index", "none"] as const) {
          const run = yield* searchCli(db.db, { wordSearch });
          const query = Effect.fnUntraced(function* (search: string) {
            const text = yield* run({ search, fields: "[]", limit: "all" });
            const result = JSON.parse(text) as {
              ok: boolean;
              rows: Row[];
              warnings: Advice[];
            };
            expect(result.ok, search).toBe(true);
            return {
              keys: new Set(result.rows.map((row) => row.indexedKey)),
              warnings: result.warnings,
            };
          });
          const check = Effect.fnUntraced(function* (
            search: string,
            expected: string | null,
          ) {
            const original = yield* query(search);
            const warning = original.warnings.find(
              (w) => w.code === "search-hint",
            )!;
            const label = `${wordSearch} ${search}`;
            expect
              .soft(warning.suggestions, label)
              .toHaveLength(expected === null ? 0 : 1);
            for (const edit of warning.suggestions) {
              const [command] = guideCommands(`obsidian zotlit:query ${edit}`);
              const corrected = command!.args.search!;
              expect.soft(corrected, label).toBe(expected);
              const edited = yield* query(corrected);
              expect.soft(edited.keys, label).toEqual(original.keys);
            }
          });
          yield* check('OR type:"book', 'type:"book');
          yield* check(
            'OR type:book   type:"journalArticle',
            'type:book   type:"journalArticle',
          );
          yield* check(
            "OR type:“book”   type:journalArticle OR",
            "type:“book”   type:journalArticle",
          );
          yield* check(
            'type:“book”   ||  type:"journalArticle',
            'type:“book”   OR  type:"journalArticle',
          );
          yield* check("OR (type:book)", null);
          if (open === generatedSearchDatabase) {
            for (const [left, right] of [
              ['"', '"'],
              ["“", "”"],
              ["＂", "＂"],
            ]) {
              for (const gap of [" ", "  ", "   "]) {
                const tag = `tag:${left}case${gap}study`;
                const phrase = tag + right;
                yield* check(`OR ${tag}`, tag);
                yield* check(`OR ${phrase}`, phrase);
                yield* check(`${phrase}   OR`, `${phrase}  `);
                yield* check(`${phrase} && type:book`, `${phrase} type:book`);
              }
            }
          }
          for (const [left, right] of [
            ["year:2014", "year:2019"],
            ["type:book", "type:journalArticle"],
            ["color:yellow", "color:red"],
            ["type:journalArticle", "year:2014"],
          ] as const) {
            const sameKey = left.split(":")[0] === right.split(":")[0];
            yield* check(`${left} OR`, left);
            yield* check(`${left} AND ${right}`, null);
            yield* check(`${left} NOT ${right}`, null);
            yield* check(
              `${left} && ${right}`,
              sameKey ? null : `${left} ${right}`,
            );
            for (const operator of ["|", "||"])
              yield* check(
                `${left} ${operator} ${right}`,
                sameKey ? `${left} OR ${right}` : null,
              );
          }
        }
      }),
    60000,
  );
});
