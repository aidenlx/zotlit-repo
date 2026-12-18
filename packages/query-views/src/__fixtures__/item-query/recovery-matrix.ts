import type { WordSearch } from "#worker/item-query/search-help.ts";
import { Effect } from "effect";
import { expect } from "vitest";

import { instruction } from "@zotlit/config/query-diagnostic";
import { checkQuery } from "@zotlit/item-query";
import { cliInput } from "@zotlit/obsidian-kit/worker/cli-input.ts";
import { QUERY_DATASETS } from "@zotlit/zotero-reads/contract/query-codec.ts";

import { guideCommands } from "./guide-commands.ts";

import { CLI_DATASETS } from "#worker/item-query/datasets.ts";
import { queryDecoder } from "#worker/item-query/decode.ts";

type Args = Record<string, string>;

const fields = {
  items: { title: "title", bad: "tytle", year: "date.year" },
  attachments: { title: "title", bad: "tytle", year: "item.date.year" },
  annotations: { title: "item.title", bad: "title", year: "item.date.year" },
};

function requests(from: (typeof QUERY_DATASETS)[number]): Args[] {
  const { title, bad } = fields[from];
  const search = "type:journalArticle";
  const collections = `${CLI_DATASETS[from].dataset.customPrefix}collections`;
  const repeated = `${collections}.within("Shared") && !${collections}.contains("Shared")`;
  const sort = '[{"field":"key","direction":"des"}]';
  const searches: Args[] = [{}, { search }, { search: "model" }];
  return [
    { filter: " ", limit: "all" },
    { filter: " ", search: "model" },
    { sort, limit: "0" },
    { fields: "tytle", group: "tags" },
    { fields: "creators[bad]" },
    { filter: "title.length()" },
    { filter: "now" },
    { filter: "contains(title)" },
    { filter: "tags.contains(" },
    { filter: "formula.isBook" },
    { fields: "formula.citationCount" },
    { fields: "formula.yea", formulas: '{"year":"1"}' },
    { filter: "formula.yea", formulas: '{"year":"1"}' },
    { fields: "tytle,formula.x" },
    { filter: repeated },
    { fields: "formula.x", formulas: JSON.stringify({ x: repeated }) },
    ...["personal", "group:123", "personal,group:123"].flatMap((library) => [
      { library, sort },
      { library, sort: sort.replace("key", "tytle") },
    ]),
    ...[
      "type:book AND year:2020",
      'type:"Journal Article" AND year:2020',
      "type:book AND year:2020 NOT tag:absent",
      'tag:"Research AND Design" AND type:book',
    ].flatMap((search): Args[] => [
      { search },
      { search, fields: "matchCount" },
      { search, fields: "matches" },
      { search, sort: "relevance" },
      { search, filter: 'match.colorName == "yellow"' },
    ]),
    ...["[]", "null", "{", '{"year":1}'].map((formulas) => ({
      formulas,
      fields: "formula.year",
    })),
    { sort, format: "csv" },
    { sort, format: "xyz" },
    { sort, format: "tsv" },
    { sort, formulas: "[]", fields: "formula.year" },
    { sort, library: "group:123", formulas: "[]", fields: "formula.year" },
    { search: "type:book AND year:2019 NOT type:thesis" },
    { search: "type:book AND year:2019 AND type:thesis" },
    { search: "-model -attention" },
    { search: "model", filter: 'match.colorName == "red" || date.year > 2015' },
    {
      search: "type:book AND year:2020",
      sort: "relevance",
      filter: 'tags == "abc"',
    },
    { formulas: '{"x":"1","y":"2"}' },
    { fields: "formula.x", formulas: '{"x":"1","y":"2"}' },
    { search: 'type:"Journal Article" year:2020', fields: "matches" },
    { group: "creators[].fullName", limit: "1" },
    { group: "item.creators[].fullName", limit: "1" },
    { format: "tsv" },
    { sort, formulas: "[]" },
    { unknown: "x" },
    { filter: "this.item == item" },
    { filter: "this.attachment == attachment" },
    ...[
      'tags == "figure"',
      'date.year == "2020"',
      'pageIndex == "1"',
      'tags != "x"',
    ].flatMap((filter): Args[] => [
      { filter, search: "model", sort: "relevance" },
      { filter, search: "model", fields: "matchCount" },
      { filter, search: "type:book AND year:2020" },
      { filter, search: "model" },
      {
        formulas: JSON.stringify({ x: filter }),
        fields: "formula.x",
        search: "model",
        sort: "relevance",
      },
    ]),
    ...[
      "date.year",
      "dateAdded.year",
      "item.date.year",
      "dateModified.year",
    ].map((x) => ({ fields: "formula.x", formulas: JSON.stringify({ x }) })),
    { filter: 'tags == "x" && tags == "y"', search: "model" },
    { filter: "matchCount > 0", sort: "tytle,relevance" },
    { filter: 'tytle == "model" && matchCount > 0', sort: "tytle,relevance" },
    { filter: 'tytle == "model" && matchCount > 0', fields: "tytle,matches" },
    {
      filter: 'tytle == "model" && matchCount > 0',
      sort: '[{"field":"key","direction":"des"}]',
    },
    {
      fields: "formula.x",
      formulas: JSON.stringify({ x: "match.colorName" }),
      filter: 'formula.x == "red"',
    },
    {
      fields: "formula.x",
      formulas: JSON.stringify({ x: 'match.tags.contains("red")' }),
      filter: "formula.x",
    },
    {
      fields: "formula.x",
      formulas: JSON.stringify({ x: "match.colorName" }),
      sort: "formula.x",
    },
    {
      group: "creators[].fullName",
      filter: 'creators.filter(value.icontains("ada")).length > 0',
      fields: "[]",
      limit: "1",
    },
    {
      group: "creators[].fullName",
      filter: 'creators.filter(value.icontains("ada")).length > 0',
      fields: "[]",
      limit: "1",
      search: "author:Nowhere",
    },
    { filter: "formula.y == 2" },
    { filter: "formula.y == 2", formulas: '{"y":"date.year"}' },
    {
      fields: "formula.x",
      formulas: JSON.stringify({ x: 'tytle == "model" && matchCount > 0' }),
    },
    { fields: `${bad},matches`, sort: "relevance", filter: 'tags == "x"' },
    { fields: `${bad},matches`, sort: "relevance", filter: 'tytle == "model"' },
    { fields: `${bad},matches`, sort: "relevance", filter: "matchCount > 0" },
    {
      fields: `${bad},matches`,
      sort: "relevance",
      formulas: JSON.stringify({ x: 'tytle == "model" && matchCount > 0' }),
    },
    {
      fields: `${bad},matches`,
      sort: "relevance",
      filter: 'match.colorName == "red"',
    },
    { fields: `${bad},matches`, sort: "relevance", filter: "matches == null" },
    { search: "model", filter: `${title}.icontains("O'Brien")` },
    {
      filter: 'indexedKey == "ABCDE234g123"',
      search: "model",
      fields: "matchCount",
    },

    ...["AND", "NOT", "&&", "|", "||", "OR"].flatMap((op): Args[] =>
      [
        `${search} ${op} year:2020`,
        `${search} ${op} type:book`,
        `${search} ${op}`,
        `${op} ${search}`,
        `type:"Journal Article" ${op} year:2020`,
        `${search} ${op} -year:2020`,
        `${search} ${op} model`,
      ].map((search) => ({ search })),
    ),
    ...[
      "model",
      "visua",
      '"scientific visualization"',
      "model OR type:book",
      "type:book OR year:2020",
      "type:book OR -type:journalArticle",
      "(type:book OR type:journalArticle year:2020)",
      "(type:book OR (type:book OR type:journalArticle))",
      "-(type:book OR type:journalArticle)",
      "year:abc",
      "-model",
      "type:book -model",
      "",
      "tag:zzzz",
      "author:zzzz",
      "type:zzzz",
      "color:zzzz",
      "collection:zzzz",
      "year:2020 NOT",
      "year:2020 AND AND type:book",
      "O'Brien",
    ].map((search) => ({ search })),
    ...[
      "matches",
      "matchCount",
      "matches[].snippet",
      "matches[0].ranges",
      "matches[0]",
      "relevance",
      "match.colorName",
      "match.tags",
      "match.color",
    ].flatMap((k): Args[] => [
      { fields: k },
      { sort: k },
      { group: k },
      { filter: `${k} == null` },
      { formulas: JSON.stringify({ x: k }), fields: "formula.x" },
      ...searches.flatMap((extra): Args[] => [
        { fields: `${bad},${k}`, ...extra },
        { sort: `${bad},${k}`, ...extra },
        {
          sort: JSON.stringify([
            { field: "key", direction: "des" },
            { field: k, direction: "asc" },
          ]),
          ...extra,
        },
        { filter: `${bad} == "model" && ${k} == null`, ...extra },
        {
          formulas: JSON.stringify({
            x: `${bad} == "model" && ${k} == null`,
          }),
          fields: "formula.x",
          ...extra,
        },
      ]),
    ]),
    ...[
      "match.colorName",
      'match.colorName == "red"',
      'match.tags.contains("a")',
      "match.tags.contains(x)",
      "match.color == red",
      "match.foo == 1",
      "match",
      "matchCount > 0",
      "matches.length > 0",
      `${bad} == "model" && matchCount > 0`,
      `${bad} == "model" && foo == null`,
      `${bad} == "model" && ${bad} == "x"`,
      `${bad} == "model"`,
      `${title} == 123`,
      `${title} == 123 && match.colorName == "red"`,
      'collections.within("Shared")',
      'indexedKey == "ABCDE234g123"',
      "formula.y == null",
    ].flatMap((filter): Args[] =>
      searches.flatMap((extra): Args[] => [
        { filter, ...extra },
        {
          formulas: JSON.stringify({ x: filter }),
          fields: "formula.x",
          ...extra,
        },
      ]),
    ),
    ...[
      "model",
      "type:book OR year:2019",
      "type:book NOT year:2019",
      search,
    ].flatMap((search): Args[] => [
      {
        search,
        fields: "formula.x,matches,matchCount",
        sort: "relevance",
        formulas: '{"x":"match.colorName"}',
      },
      { search, filter: `${title}.icontains("cat")` },
      { search, sort: "relevance" },
      { search, fields: "matches" },
      { search, fields: bad, sort: "relevance" },
      { search, fields: "formula.x", formulas: '{"x":"match.colorName"}' },
      { search, group: "creators" },
      { search, group: bad },
      { search, fields: `${bad},matches,matchCount`, sort: `${bad},relevance` },
      {
        search,
        sort: '[{"field":"key","direction":"des"},{"field":"dateModified","direction":"as"},{"field":"relevance","direction":"asc"}]',
      },
    ]),
    { fields: "formula.x" },
    { group: "tags" },
    { sort: "formula.x", formulas: '{"x":"1"}' },
    { sort: "tytle", limit: "all" },
    { fields: 'tytle,custom["zzzz"]' },
    { fields: bad, filter: "matchCount > 0" },
  ];
}

interface Advice {
  message: string;
  expected: string[];
  code: string;
  hint: string;
  report: string[];
  suggestions: string[];
  location: { argument: string; path: string };
}

function retry(args: Args, message: Advice, suggestion: string) {
  const corrected = { ...args };
  const { argument, path } = message.location;
  if (
    message.code === "search-incomplete" &&
    message.hint.includes("Omit search")
  )
    delete corrected.search;
  if (
    /^(?:sort|fields|filter|formulas|group|search|library|from)=/u.test(
      suggestion,
    )
  ) {
    const [command] = guideCommands(`obsidian zotlit:query ${suggestion}`);
    return { ...corrected, ...command!.args };
  }
  if (message.code === "unknown-collection")
    corrected[argument] = args[argument]!.replace("Shared", suggestion);
  else if (argument === "formulas") {
    const formulas = JSON.parse(args.formulas!) as Args;
    corrected.formulas = JSON.stringify({ ...formulas, [path]: suggestion });
  } else corrected[argument] = suggestion;
  return corrected;
}

export const verifyCorrections = Effect.fnUntraced(function* (
  mode: WordSearch,
  run: (args: Args) => Effect.Effect<string, Error>,
) {
  const instructions = new Set<string>();
  const decode = queryDecoder(() => true);
  const query = Effect.fnUntraced(function* (args: Args) {
    const result = yield* run(args);
    const answer = JSON.parse(result) as {
      ok: boolean;
      diagnostic?: Advice;
      warnings?: Advice[];
    };
    for (const d of answer.warnings ?? [answer.diagnostic!]) {
      for (const text of [d.message, ...d.expected, ...d.report.slice(0, -1)])
        if (instruction(text)) instructions.add(text);
    }
    return answer;
  });
  for (const from of QUERY_DATASETS) {
    const cases = requests(from);
    expect(cases).toHaveLength(508);
    const correctedCodes = new Set<string>();
    const failures: unknown[] = [];
    for (const params of cases) {
      const args = { from, limit: "2", ...params };
      const answer = yield* query(args);
      for (const message of answer.warnings ?? [answer.diagnostic!]) {
        expect(message.report[0]).toBe(message.message);
        expect(message.report.at(-1)).toBe(message.hint);
        if (message.suggestions.length === 0) {
          expect
            .soft(message.hint, JSON.stringify(args))
            .toMatch(/^No correction/u);
        } else {
          const prefix =
            message.code === "search-incomplete" ? "Omit search. " : "";
          expect
            .soft(message.hint)
            .toBe(`${prefix}Try: ${message.suggestions[0]}`);
        }
        if (mode === "none")
          expect
            .soft(JSON.stringify(message))
            .not.toMatch(
              /output=|\boutput\b|this-(?:item|attachment)|\bvault\b|plugin log/iu,
            );
        if (params.sort && params.formulas === "[]") {
          expect.soft(message.report.join(" ")).toContain("sort[0].direction");
          expect.soft(message.suggestions).toEqual([]);
        }
        if (message.code === "unknown-formula") {
          expect.soft(message.suggestions).toEqual([]);
          expect
            .soft(message.expected)
            .toEqual(Object.keys(JSON.parse(params.formulas ?? "{}") as Args));
        }
        if (
          params.fields === "formula.year" ||
          params.fields === "tytle,formula.x"
        )
          expect.soft(message.suggestions).toEqual([]);
        if (params.library === "personal")
          expect.soft(message.suggestions).toHaveLength(1);
        if (
          message.code === "search-hint" &&
          params.search === 'type:"Journal Article" AND year:2020' &&
          !params.fields &&
          !params.sort &&
          !params.filter
        ) {
          expect(message.suggestions).toEqual([
            `search='type:"Journal Article" year:2020'`,
          ]);
        }
        for (const suggestion of message.suggestions) {
          const corrected = retry(args, message, suggestion);
          const decoded = yield* decode(cliInput(corrected));
          const fault = checkQuery(
            CLI_DATASETS[from].dataset,
            decoded,
            mode === "index",
          );
          const result = yield* query(corrected);
          if (
            fault ||
            !result.ok ||
            result.warnings?.some((w) => w.code === message.code)
          ) {
            failures.push({
              args,
              suggestion,
              check: fault?.code,
              error: result.diagnostic?.code,
              warnings: result.warnings?.map((w) => w.code),
            });
          }
          correctedCodes.add(message.code);
        }
      }
    }
    expect.soft(failures, from).toEqual([]);
    expect.soft(correctedCodes).toContain("unknown-field");
    const year = fields[from].year;
    const valid: Args[] = [
      { filter: `${year} == "2020"` },
      {
        fields: "formula.x",
        formulas: JSON.stringify({ x: `${year} == "2020"` }),
      },
    ];
    for (const args of valid) {
      const original = { from, ...args, limit: "2" };
      const { warnings } = yield* query(original);
      const warning = warnings![0]!;
      expect(warning.code).toBe("never-true");
      expect(warning.suggestions).toHaveLength(1);
      const result = yield* query(
        retry(original, warning, warning.suggestions[0]!),
      );
      expect(result).toMatchObject({ ok: true, warnings: [] });
    }
  }
  expect([...instructions]).toEqual([]);
});

export function verifyCloudCorrections(run: (args: Args) => Promise<string>) {
  return Effect.runPromise(
    verifyCorrections("none", (args) => Effect.promise(() => run(args))),
  );
}
