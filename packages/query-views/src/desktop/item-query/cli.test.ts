import type {
  SearchCli,
  SearchCliOptions,
} from "#__fixtures__/item-query/search-cli.ts";
import type { SearchDatabase } from "#__fixtures__/item-query/search-scenario.ts";
import { it, layer } from "@effect/vitest";
import { Context, Deferred, Effect, Fiber, Layer, Scheduler } from "effect";
import { isAbsolute } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { CliData } from "obsidian";
import { describe, expect } from "vitest";

import { openScenarioDatabase } from "@zotlit/db-testing/scenario";
import type { ScenarioDatabase } from "@zotlit/db-testing/scenario";
import { connectClient } from "@zotlit/db/client/node";
import type { NodeDatabaseClient } from "@zotlit/db/client/node";
import { ItemQueryDatabase } from "@zotlit/db/item-query";
import type { Diagnostic as WireDiagnostic } from "@zotlit/item-query";
import { ItemQueryScheduler } from "@zotlit/item-query";
import { fakeCliHost } from "@zotlit/obsidian-kit/__fixtures__/cli-host.ts";
import { cliInput } from "@zotlit/obsidian-kit/worker/cli-input.ts";
import {
  anyOf,
  arrayContaining,
  stringContaining,
} from "@zotlit/shared/__fixtures__/matchers";
import { MY_LIBRARY_SCOPE } from "@zotlit/zotero-reads/contract/library-scope.ts";
import type { LibraryScope } from "@zotlit/zotero-reads/contract/library-scope.ts";

import {
  createQueryCancelHandler,
  guideHandler,
  registerQueryCli,
} from "./cli.ts";

import { answerText } from "#__fixtures__/item-query/answer-text.ts";
import { expectDescription } from "#__fixtures__/item-query/operational-diagnostic.ts";
import { searchCli } from "#__fixtures__/item-query/search-cli.ts";
import {
  FIXTURE_LIBRARY,
  openSearchDatabase,
} from "#__fixtures__/item-query/search-scenario.ts";
import {
  DIAGNOSTIC_HINTS,
  RESULT_TOO_LARGE_HINTS,
  DESCRIPTIONS,
  diagnostic,
  failure,
  QUERY_CANCEL_COMMAND,
  QUERY_COMMAND,
  QUERY_GUIDE_COMMAND,
  QUERY_SCHEMA_COMMAND,
  rejectionDiagnostic,
} from "#worker/item-query/contract.ts";
import { queryDecoder } from "#worker/item-query/decode.ts";
import { decodeGuideArguments } from "#worker/item-query/guide.ts";
import {
  GUIDE_EXAMPLES,
  GUIDE_FILTERS,
  renderGuide,
} from "#worker/item-query/guide.ts";
import {
  serializeReply,
  ENGINE_CODES,
  WARNING_CODES,
} from "#worker/item-query/render.ts";
import { SEARCH_WARNING_HINTS } from "#worker/item-query/search-warnings.ts";

const itemQueryGuideHandler = guideHandler;

function answerTextOf(
  scenario: ScenarioDatabase<NodeDatabaseClient>,
  scope: LibraryScope = MY_LIBRARY_SCOPE,
) {
  return (params: CliData = {}) =>
    queryDecoder(isAbsolute)(cliInput(params)).pipe(
      Effect.flatMap((query) =>
        answerText(
          {
            schema: false,
            dataset: query.from,
            command: QUERY_COMMAND,
            query,
            scope,
          },
          {
            identity: Effect.succeed({
              vault: { name: "Research", path: "/vaults/research" },
              source: {
                kind: "file" as const,
                id: "source-1",
                databasePath: "/zotero/zotero.sqlite",
              },
            }),
          },
        ),
      ),
      Effect.scoped,
      Effect.provideService(ItemQueryDatabase, { client: scenario.db }),
      Effect.provideService(Scheduler.Scheduler, new ItemQueryScheduler()),
    );
}

function answerOf(
  scenario: ScenarioDatabase<NodeDatabaseClient>,
  scope: LibraryScope = MY_LIBRARY_SCOPE,
) {
  const answerText = answerTextOf(scenario, scope);
  return (params: CliData = {}) =>
    answerText(params).pipe(
      Effect.map((text) => JSON.parse(text) as Record<string, unknown>),
    );
}

const scenarioOf = (options?: Parameters<typeof openScenarioDatabase>[1]) =>
  Effect.acquireDisposable(
    Effect.sync(() => openScenarioDatabase(connectClient, options)),
  );

describe("zotlit:query-cancel", () => {
  function cancelOf(active: readonly string[]) {
    const requested: string[] = [];
    const handler = createQueryCancelHandler((id) =>
      Effect.sync(() => {
        requested.push(id);
        return active.includes(id);
      }),
    );
    return {
      requested,
      run: (params: CliData) =>
        handler(cliInput(params)).pipe(
          Effect.map((text) => JSON.parse(text) as Record<string, unknown>),
        ),
    };
  }

  it.effect("answers that it requested the cancel of an active query", () =>
    Effect.gen(function* () {
      const { run, requested } = cancelOf(["export-a"]);

      const answer = yield* run({ id: "export-a" });

      expect(answer).toEqual({
        contractVersion: 4,
        command: QUERY_CANCEL_COMMAND,
        ok: true,
        id: "export-a",
        cancelRequested: true,
      });
      expect(requested).toEqual(["export-a"]);
    }),
  );

  it.effect(
    "answers that it requested no cancel for an ID with no active query",
    () =>
      Effect.gen(function* () {
        const { run } = cancelOf(["export-a"]);

        const answer = yield* run({ id: "export-b" });
        expect(answer).toEqual({
          contractVersion: 4,
          command: QUERY_CANCEL_COMMAND,
          ok: true,
          id: "export-b",
          cancelRequested: false,
        });
      }),
  );

  it.effect.each<[CliData, string]>([
    [{}, "id"],
    [{ id: "" }, "id"],
    [{ id: "a b" }, "id"],
    [{ id: "export-a", limit: "1" }, "limit"],
  ])("rejects %j and cancels nothing", ([params, parameter]) =>
    Effect.gen(function* () {
      const { run, requested } = cancelOf(["export-a"]);

      const paramsResult = yield* run(params);
      expect(paramsResult).toMatchObject({
        command: QUERY_CANCEL_COMMAND,
        ok: false,
        diagnostic: { code: "invalid-argument", details: { parameter } },
      });
      expect(requested).toEqual([]);
    }),
  );
});

describe("zotlit:query formulas", () => {
  it.effect(
    "answers formula.<name> in each row and echoes formulas in the request",
    () =>
      Effect.gen(function* () {
        const scenario = yield* scenarioOf();
        const run = answerOf(scenario);

        const answer = yield* run({
          filter: 'indexedKey == "BK2MNTH2"',
          formulas: '{"year":"date.year","unused":"title"}',
          fields: "formula.year",
        });

        expect(answer).toMatchObject({
          ok: true,
          request: {
            formulas: { year: "date.year", unused: "title" },
            fields: ["formula.year"],
          },
          warnings: [
            {
              code: "unused-formula",
              location: { argument: "formulas", path: "unused" },
            },
          ],
          rows: [{ indexedKey: "BK2MNTH2", values: { "formula.year": 2019 } }],
        });
      }),
  );

  it.effect("fails a wrong Formula with a diagnostic that names it", () =>
    Effect.gen(function* () {
      const scenario = yield* scenarioOf();
      const run = answerOf(scenario);

      const answer = yield* run({
        formulas: '{"short":"title.nope()"}',
        fields: "formula.short",
      });

      expect(answer).toMatchObject({
        ok: false,
        diagnostic: {
          code: "unknown-function",
          location: { argument: "formulas", path: "short" },
          report: arrayContaining([stringContaining("formula.short")]),
        },
      });
    }),
  );
});

describe("zotlit:query formula answer text", () => {
  it.effect.each<[string, CliData]>([
    [
      "a Formula that fields reads",
      {
        filter: 'indexedKey == "BK2MNTH2"',
        formulas: '{"year":"date.year","unused":"title"}',
        fields: "title,formula.year",
      },
    ],
    [
      "a wrong Formula that fields reads",
      { formulas: '{"bad":"title * 2"}', fields: "title,formula.bad" },
    ],
    [
      "a wrong Formula that another Formula reads",
      {
        formulas: '{"a":"formula.bad + 1","bad":"title * 2"}',
        fields: "title,formula.a",
      },
    ],
    [
      "a wrong Formula that the filter reads",
      {
        filter: "formula.bad > 0",
        formulas: '{"bad":"title * 2"}',
        fields: "title",
      },
    ],
    [
      "a Formula that fields reads and no request defines",
      { formulas: '{"year":"date.year"}', fields: "title,formula.yeer" },
    ],
  ])("keeps the answer text for %s", ([, params]) =>
    Effect.gen(function* () {
      const scenario = yield* scenarioOf();

      const formulaAnswer = yield* answerTextOf(scenario)(params);
      expect(formulaAnswer).toMatchSnapshot();
    }),
  );
});

class SearchCliScenario extends Context.Service<
  SearchCliScenario,
  { readonly database: SearchDatabase; readonly run: SearchCli }
>()("zotlit/query-views/SearchCliScenario") {}

const searchScenario = (
  options?: SearchCliOptions,
  prepare?: (database: SearchDatabase) => void,
) =>
  Layer.effect(SearchCliScenario)(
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

const searchAnswer = (params: CliData) =>
  Effect.flatMap(Effect.service(SearchCliScenario), ({ run }) => run(params));

const indexSkip =
  FIXTURE_LIBRARY === null
    ? ` (skipped: packages/search-tokenizer/libraries has no library for ${process.platform} ${process.arch})`
    : "";

describe.skipIf(FIXTURE_LIBRARY === null)(
  `zotlit:query search= on the indexed scenario database${indexSkip}`,
  () => {
    layer(searchScenario(), { timeout: 60_000 })((it) => {
      it.effect.each<[string, CliData]>([
        [
          "items",
          {
            search: "author:Lovelace exact",
            fields: "title,matches,matchCount",
          },
        ],
        [
          "annotations",
          {
            from: "annotations",
            search: "sampling OR methodical",
            fields: "comment,matches,matchCount",
          },
        ],
        [
          "attachments",
          {
            from: "attachments",
            search: "研究方法",
            fields: "title,matches,matchCount",
          },
        ],
      ])(
        "answers a search on %s with the request, the search and the matches of each row",
        ([, params]) =>
          Effect.map(searchAnswer(params), (text) =>
            expect(text).toMatchSnapshot("answer"),
          ),
      );

      it.effect.each<[string, CliData]>([
        ["an OR between a word and a condition", { search: "memory OR tag:x" }],
        ["an empty search", { search: "" }],
        [
          "matches with a search of conditions only",
          { search: "tag:x", fields: "title,matches" },
        ],
        ["relevance with no search", { sort: "relevance" }],
      ])("fails %s with the diagnostic of the engine", ([, params]) =>
        Effect.map(searchAnswer(params), (text) =>
          expect(text).toMatchSnapshot("failure"),
        ),
      );
    });
  },
);

describe("zotlit:query-guide", () => {
  it.effect("decodes the guide topic, or null for the quickstart", () =>
    Effect.gen(function* () {
      const guideArguments = yield* decodeGuideArguments(
        cliInput({ topic: "filter" }),
      );
      expect(guideArguments).toBe("filter");
      const quickstartTopic = yield* decodeGuideArguments(cliInput({}));
      expect(quickstartTopic).toBeNull();
      for (const [params, parameter] of [
        [{ topic: "nope" }, "topic"],
        [{ "--topic": "filter" }, "--topic"],
      ] as const) {
        const error = yield* Effect.flip(
          decodeGuideArguments(cliInput(params)),
        );
        expect(rejectionDiagnostic(error)).toMatchObject({
          code: "invalid-argument",
          details: { parameter },
        });
      }
    }),
  );

  it.effect("answers an unknown topic with the diagnostic envelope", () =>
    Effect.gen(function* () {
      const itemQueryGuideHandlerResult = yield* itemQueryGuideHandler(
        cliInput({
          topic: "bogus",
        }),
      );
      const answer: unknown = JSON.parse(itemQueryGuideHandlerResult);

      expect(answer).toMatchObject({
        contractVersion: 4,
        command: QUERY_GUIDE_COMMAND,
        ok: false,
        diagnostic: {
          code: "invalid-argument",
          details: { parameter: "topic" },
        },
      });
    }),
  );

  it.effect("shows only commands and filters that run", () =>
    Effect.gen(function* () {
      const scenario = yield* scenarioOf({ annotations: true });
      scenario.sqlite
        .prepare(
          "insert into collections (collectionName, libraryID, key) values ('Shared key', 1, 'SHAREDCL')",
        )
        .run();
      const run = answerOf(scenario);
      const failures: string[] = [];

      for (const args of GUIDE_EXAMPLES) {
        const answer = yield* run(args);
        if (!answer.ok || !isDeepStrictEqual(answer.warnings, []))
          failures.push(JSON.stringify({ args, answer }));
      }
      for (const filter of GUIDE_FILTERS) {
        const answer = yield* run({ filter, fields: "[]" });
        if (!answer.ok || !isDeepStrictEqual(answer.warnings, []))
          failures.push(JSON.stringify({ filter, answer }));
      }

      expect(GUIDE_EXAMPLES.length).toBeGreaterThan(0);
      expect(GUIDE_FILTERS.length).toBeGreaterThan(0);
      expect(failures).toEqual([]);
    }),
  );

  it("prints each diagnostic code of the adapter and each Query Warning of a search with its recovery text", () => {
    const parse = (list: string) =>
      Object.fromEntries(
        list
          .trim()
          .split(/\n {2}(?! )/)
          .map((entry) => {
            const text = entry.replaceAll(/\n {4}/g, " ");
            const at = text.indexOf(": ");
            return [text.slice(0, at), text.slice(at + 2)];
          }),
      );
    const [, lists] = renderGuide("results").split(
      "A diagnostic can give a more specific action.\n",
    );
    const [codes, warnings] = lists!.split(
      "each warning gives the action for its case, and topic=search tells more:\n",
    );

    expect({
      codes: parse(
        codes!.slice(0, codes!.lastIndexOf("\n  The Query Warnings")),
      ),
      warnings: parse(warnings!),
    }).toEqual({
      codes: {
        ...DIAGNOSTIC_HINTS,
        ...ENGINE_CODES,
        ...WARNING_CODES,
        ...Object.fromEntries(
          Object.entries(RESULT_TOO_LARGE_HINTS).map(([command, hint]) => [
            `result-too-large from ${command}`,
            hint,
          ]),
        ),
      },
      warnings: SEARCH_WARNING_HINTS,
    });
  });

  it("shows each example where a shell passes it through unchanged", () => {
    const quoted = GUIDE_EXAMPLES.flatMap((example) =>
      Object.values(example),
    ).filter((value) => value.includes("'"));

    expect(quoted).toEqual([]);
  });
});

describe("registerQueryCli", () => {
  it.effect(
    "registers the command with its flags and cancels a run when its handler is interrupted",
    () =>
      Effect.gen(function* () {
        const { host, commands, command } = fakeCliHost();
        const started = yield* Deferred.make<void>();
        const interrupted = yield* Deferred.make<void>();

        registerQueryCli(host, {
          query: () =>
            Deferred.succeed(started, undefined).pipe(
              Effect.andThen(Effect.never),
              Effect.onInterrupt(() =>
                Deferred.succeed(interrupted, undefined),
              ),
            ),
          cancel: (id) => Effect.succeed(id === "export-a"),
          schema: () => Effect.succeed(""),
          values: () => Effect.succeed("values"),
        });

        expect(command(QUERY_COMMAND).flags).toEqual(
          expect.objectContaining({
            filter: anyOf(Object),
            fields: anyOf(Object),
            sort: anyOf(Object),
            limit: anyOf(Object),
            library: anyOf(Object),
            from: anyOf(Object),
            id: anyOf(Object),
          }),
        );
        expect(command(QUERY_CANCEL_COMMAND).flags).toEqual(
          expect.objectContaining({ id: anyOf(Object) }),
        );
        expect(command("zotlit:query-values").flags).toEqual(
          expect.objectContaining({
            kind: anyOf(Object),
            library: anyOf(Object),
            match: anyOf(Object),
            limit: anyOf(Object),
          }),
        );
        const handlerFor = (name: string) => command(name).handler;
        const valuesAnswer = yield* handlerFor("zotlit:query-values")(
          cliInput({
            kind: "collections",
          }),
        );
        expect(valuesAnswer).toBe("values");
        const cancelAnswer = yield* handlerFor(QUERY_CANCEL_COMMAND)(
          cliInput({
            id: "export-a",
          }),
        );
        expect(JSON.parse(cancelAnswer)).toMatchObject({
          cancelRequested: true,
        });
        expect(command(QUERY_SCHEMA_COMMAND).flags).toEqual(
          expect.objectContaining({ from: anyOf(Object) }),
        );
        expect(command(QUERY_GUIDE_COMMAND).flags).toEqual(
          expect.objectContaining({ topic: anyOf(Object) }),
        );
        expect([...commands.keys()]).toEqual([
          "zotlit:query",
          "zotlit:query-schema",
          "zotlit:query-values",
          "zotlit:query-guide",
          "zotlit:query-cancel",
        ]);
        const run = yield* Effect.forkChild(
          handlerFor(QUERY_COMMAND)(cliInput({})),
        );
        yield* Deferred.await(started);
        const isDone = yield* Deferred.isDone(interrupted);
        expect(isDone).toBe(false);
        yield* Fiber.interrupt(run);
        const doneAfterInterrupt = yield* Deferred.isDone(interrupted);
        expect(doneAfterInterrupt).toBe(true);
      }),
  );
});

it.each(Object.keys(DESCRIPTIONS) as (keyof typeof DESCRIPTIONS)[])(
  "renders operational %s without an excerpt",
  (code) => {
    const value = diagnostic(code);
    const answer = JSON.parse(failure(QUERY_COMMAND, value)) as {
      diagnostic: WireDiagnostic;
    };
    expect(answer.diagnostic).toMatchObject({
      severity: "error",
      found: "",
      expected: [],
      suggestions: [],
    });
    if (code !== "query-time-limit") expectDescription(answer.diagnostic);
    expect(answer.diagnostic.excerpt).toBeUndefined();
  },
);

it.each([
  ["online-record-too-large", "fields", "One row of the result"],
  ["online-record-too-large", "sort", "One sort record"],
  ["online-result-too-large", "limit", "The complete result"],
] as const)(
  "describes the memory limit for %s on %s",
  (code, parameter, subject) => {
    const value = serializeReply(diagnostic(code, { parameter }));
    expect(value.message).toBe(`${subject} exceeds the available memory.`);
    expectDescription(value);
  },
);

it("gives no unchecked correction for a result over the inline limit", () => {
  const value = serializeReply(diagnostic("result-too-large"));
  expect(value.hint).toBe(
    "No correction. The answer exceeds the inline size limit.",
  );
  expect(value.report).toEqual([value.message, value.hint]);
  expect(value.suggestions).toEqual([]);
});
