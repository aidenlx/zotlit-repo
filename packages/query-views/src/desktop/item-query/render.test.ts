import { assert, expect, it } from "@effect/vitest";
import { Effect } from "effect";

import { openScenarioDatabase } from "@zotlit/db-testing/scenario";
import { connectClient } from "@zotlit/db/client/node";
import { ItemQueryDatabase } from "@zotlit/db/item-query";
import {
  ANNOTATIONS,
  collectQuery,
  ITEMS,
  LITERAL_BYTES,
} from "@zotlit/item-query";
import type { ItemQueryRequest } from "@zotlit/item-query";
import reports from "@zotlit/item-query/diagnostic-reports.json" with { type: "json" };

import { searchCli } from "#__fixtures__/item-query/search-cli.ts";
import {
  engineReply,
  serializeReply,
  warningReply,
} from "#worker/item-query/render.ts";

it.effect.each(reports)(
  "keeps the code, the place and the fault of $name",
  ({ request, ...setup }) =>
    Effect.gen(function* () {
      const db = yield* Effect.acquireDisposable(
        Effect.sync(() =>
          openScenarioDatabase(connectClient, { annotations: true }),
        ),
      );
      if (setup.withoutCustomFields)
        db.sqlite.exec("update fieldsCombined set custom = 0");
      if (setup.customFieldName !== undefined)
        db.sqlite
          .prepare(
            "update fieldsCombined set fieldName = ? where fieldName = 'review.status'",
          )
          .run(setup.customFieldName);
      const { reply, source, reason } = yield* collectQuery(
        setup.dataset === "annotations" ? ANNOTATIONS : ITEMS,
        {
          libraries: [{ libraryID: 1, groupID: null }],
          ...request,
        } as ItemQueryRequest,
      ).pipe(
        Effect.provideService(ItemQueryDatabase, { client: db.db }),
        Effect.match({
          onFailure: (error) => {
            assert(error._tag === "ItemQueryError");
            const { dataset, fault, diagnostic: source } = error;
            return {
              reply: engineReply(error),
              source,
              reason: {
                code: "engine",
                params: [{ dataset: dataset.id, fault: { kind: fault.kind } }],
              },
            };
          },
          onSuccess: ({ warnings }) => {
            const source = warnings[0]!;
            return {
              reply: warningReply(source),
              source,
              reason: { code: "warning", params: [{ code: source.code }] },
            };
          },
        }),
      );
      expect(reply.message).toMatchObject(reason);
      const { code, location } = source;
      expect(serializeReply(reply)).toMatchObject({ code, location });
    }),
);

it.effect.each<{
  name: string;
  args: Record<string, string>;
  code: string;
  location: object;
}>([
  {
    name: "a search field in the filter",
    args: { search: "review", filter: "matchCount > 0" },
    code: "unknown-field",
    location: { argument: "filter", span: { from: 0, to: 10 } },
  },
  {
    name: "a search field in the sort",
    args: { search: "review", sort: "matches" },
    code: "unknown-field",
    location: { argument: "sort", path: "sort[0].field" },
  },
  {
    name: "a path below matches",
    args: { search: "review", fields: "matches[].snippet" },
    code: "unknown-field",
    location: { argument: "fields", path: "fields[0]" },
  },
  {
    name: "hasTag with no tag",
    args: { filter: "hasTag()" },
    code: "invalid-filter",
    location: { argument: "filter", span: { from: 0, to: 8 } },
  },
  {
    name: "a condition on match with a number",
    args: { search: "review", filter: "match.tags.contains(2)" },
    code: "invalid-filter",
    location: { argument: "filter", span: { from: 20, to: 21 } },
  },
  {
    name: "a text over the literal limit",
    args: { filter: `title == "${"a".repeat(LITERAL_BYTES + 1)}"` },
    code: "invalid-filter",
    location: { argument: "filter", span: { from: 9, to: LITERAL_BYTES + 12 } },
  },
  {
    name: "a sort by a Formula",
    args: { formulas: '{"n":"1"}', sort: "formula.n" },
    code: "unsortable-field",
    location: { argument: "sort", path: "sort[0].field" },
  },
  {
    name: "a group by a Formula",
    args: { formulas: '{"n":"1"}', group: "formula.n" },
    code: "invalid-group",
    location: { argument: "group", span: { from: 0, to: 9 } },
  },
])("gives the code and the place of $name", ({ args, code, location }) =>
  Effect.gen(function* () {
    const db = yield* Effect.acquireDisposable(
      Effect.sync(() => openScenarioDatabase(connectClient)),
    );
    const run = yield* searchCli(db.db);
    const text = yield* run(args);
    expect(JSON.parse(text)).toMatchObject({
      ok: false,
      diagnostic: { code, location },
    });
  }),
);

it.effect.each(["index", "none"] as const)(
  "warns about the formula and not about the filter on %s",
  (wordSearch) =>
    Effect.gen(function* () {
      const db = yield* Effect.acquireDisposable(
        Effect.sync(() => openScenarioDatabase(connectClient)),
      );
      const run = yield* searchCli(db.db, { wordSearch });
      const text = yield* run({
        filter: 'title == "not-a-title"',
        fields: "formula.n",
        formulas: JSON.stringify({ n: 'date.year != "2014"' }),
      });
      expect(JSON.parse(text)).toMatchObject({
        returnedCount: 0,
        warnings: [
          {
            code: "always-true",
            location: { argument: "formulas", path: "n" },
          },
        ],
      });
    }),
);
