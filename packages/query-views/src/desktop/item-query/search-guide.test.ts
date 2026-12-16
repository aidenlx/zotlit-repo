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

interface Answer {
  readonly ok: boolean;
  readonly warnings: readonly unknown[];
  readonly rows?: readonly unknown[];
  readonly groups?: readonly unknown[];
}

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
    });
  },
);
