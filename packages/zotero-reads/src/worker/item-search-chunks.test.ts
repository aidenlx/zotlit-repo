import { it } from "@effect/vitest";
import { Context, Effect, Layer, Scheduler } from "effect";
import { expect } from "vitest";

import { ItemQueryScheduler } from "@zotlit/item-query";

import { Connection, read } from "./connection.ts";
import { fullTextSearch } from "./full-text.ts";
import { hitsWithItems, searchItemHits } from "./item-search.ts";

import { MATCH_RULE_PAPERS, matchRuleSeed } from "#__fixtures__/match-rules.ts";
import { mobileWebApiSource, seededApi } from "#__fixtures__/web-api.ts";

const REQUEST = { libraryIDs: [1], query: "", limit: 50, slipTerms: 8 };

it.live(
  "reads the Items of a search ten hits at a time, with a pause before each read",
  () =>
    Effect.gen(function* () {
      const context = yield* Layer.build(
        mobileWebApiSource(
          seededApi(matchRuleSeed(MATCH_RULE_PAPERS), {
            userID: 42,
            username: "reader",
          }),
        ),
      );
      const connection = Context.get(context, Connection);
      yield* connection.refresh;
      const client = yield* connection.borrow;
      const events: (number | "pause")[] = [];
      const scheduler = new ItemQueryScheduler({
        budgetMs: Number.POSITIVE_INFINITY,
        pause: (resume) => {
          events.push("pause");
          const timer = setTimeout(resume, 0);
          return () => clearTimeout(timer);
        },
      });

      const hits = yield* searchItemHits(
        (f) =>
          Effect.tap(read(client, f), (rows) =>
            Effect.sync(() => events.push((rows as unknown[]).length)),
          ),
        REQUEST,
      ).pipe(Effect.provideService(Scheduler.Scheduler, scheduler));

      const expected = hitsWithItems(client, fullTextSearch(client, REQUEST));
      expect(expected.length).toBeGreaterThan(20);
      expect(hits).toEqual(expected);
      const chunks = Math.ceil(expected.length / 10);
      expect(events).toEqual([
        expected.length,
        ...Array.from({ length: chunks }, (_, chunk) => [
          "pause",
          Math.min(10, expected.length - chunk * 10),
        ]).flat(),
      ]);
    }).pipe(Effect.scoped),
);
