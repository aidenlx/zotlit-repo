import { assert, expect, it } from "@effect/vitest";
import { Effect } from "effect";

import { openScenarioDatabase } from "@zotlit/db-testing/scenario";
import { connectClient } from "@zotlit/db/client/node";
import { ItemQueryDatabase } from "@zotlit/db/item-query";
import { ANNOTATIONS, collectQuery, ITEMS } from "@zotlit/item-query";
import type { ItemQueryRequest } from "@zotlit/item-query";
import reports from "@zotlit/item-query/diagnostic-reports.json" with { type: "json" };

import { searchCli } from "#__fixtures__/item-query/search-cli.ts";
import {
  engineReply,
  serializeReply,
  warningReply,
} from "#worker/item-query/render.ts";

it.effect.each(reports)(
  "preserves the reason for $name",
  ({ request, report, ...setup }) =>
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
      const result = yield* collectQuery(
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
            return engineReply(error);
          },
          onSuccess: ({ warnings }) => warningReply(warnings[0]!),
        }),
      );
      expect(serializeReply(result).message).toBe(report[0]);
    }),
);

it.effect.each([
  [
    { search: "review", filter: "matchCount > 0" },
    /matchCount.*only in fields/u,
  ],
  [{ search: "review", sort: "matches" }, /matches.*only in fields/u],
  [{ search: "review", fields: "matches[].snippet" }, /matches.*whole/u],
  [{ filter: "hasTag()" }, /hasTag.*quotes/u],
  [{ search: "review", filter: "match.tags.contains(2)" }, /match.*quotes/u],
  [{ filter: `title == "${"a".repeat(4097)}"` }, /4096 UTF-8 bytes/u],
  [{ formulas: '{"n":"1"}', sort: "formula.n" }, /cannot sort by formula.n/u],
  [{ formulas: '{"n":"1"}', group: "formula.n" }, /cannot group by formula.n/u],
] as const)("explains the failed rule %#", ([args, reason]) =>
  Effect.gen(function* () {
    const db = yield* Effect.acquireDisposable(
      Effect.sync(() => openScenarioDatabase(connectClient)),
    );
    const run = yield* searchCli(db.db);
    const text = yield* run(args);
    const { diagnostic } = JSON.parse(text) as {
      diagnostic: { message: string };
    };
    expect(diagnostic.message).toMatch(reason);
  }),
);

it.effect.each(["index", "none"] as const)(
  "names the formula without blaming the filter on %s",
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
      const answer = JSON.parse(text) as {
        returnedCount: number;
        warnings: { message: string; report: string[] }[];
      };
      expect(answer.returnedCount).toBe(0);
      const warning = answer.warnings[0]!;
      expect(warning.message).toMatch(/^In formula\.n: .*always true/u);
      expect(warning.report[0]).toBe(warning.message);
      expect(warning.report.join(" ")).not.toContain("selects every");
    }),
);
