import type { SearchCli } from "#__fixtures__/item-query/search-cli.ts";
import { describe, expect, it, layer } from "@effect/vitest";
import { Context, Effect, Layer } from "effect";

import { SEARCH_SCHEMA } from "@zotlit/item-query";

import { openFixtureSearchDatabase } from "#__fixtures__/item-query/fixture-search.ts";
import { searchCli } from "#__fixtures__/item-query/search-cli.ts";
import { FIXTURE_LIBRARY } from "#__fixtures__/item-query/search-scenario.ts";
import { GUIDE_TOPIC_NAMES, renderGuide } from "#worker/item-query/guide.ts";
import { SEARCH_GUIDE_EXAMPLES } from "#worker/item-query/search-guide.ts";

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
  readonly groups?: readonly unknown[];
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
        "each run with no warning, and each gives a row or a group",
        () =>
          Effect.gen(function* () {
            const { run } = yield* Scenario;
            const failures: string[] = [];
            for (const args of SEARCH_GUIDE_EXAMPLES) {
              const text = yield* run(args);
              const answer = JSON.parse(text) as Answer;
              const found = (answer.rows ?? answer.groups ?? []).length;
              if (!answer.ok || answer.warnings.length > 0 || found === 0)
                failures.push(JSON.stringify({ args, answer }));
            }
            expect(SEARCH_GUIDE_EXAMPLES.length).toBeGreaterThan(10);
            expect(failures).toEqual([]);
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
