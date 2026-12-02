import type { SearchHit } from "#contract/rpc.ts";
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

const hasItem = (rows: unknown): rows is readonly SearchHit[] =>
  Array.isArray(rows) &&
  rows.length > 0 &&
  typeof rows[0] === "object" &&
  rows[0] !== null &&
  "item" in rows[0];

it.live.each([
  { name: "no text", query: "" },
  { name: "a ranked word", query: "kahneman" },
  { name: "a short prefix", query: "ka" },
  { name: "a misspelt word", query: "kahnemann" },
])(
  "runs each statement of a search for $name in its own turn, and reads the shown part of the Items fifty hits at a time",
  ({ query }) =>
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
      const events: ("pause" | "read")[] = [];
      const itemReads: number[] = [];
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
            Effect.sync(() => {
              events.push("read");
              if (hasItem(rows)) itemReads.push(rows.length);
            }),
          ),
        { ...REQUEST, query },
      ).pipe(Effect.provideService(Scheduler.Scheduler, scheduler));

      const plain = yield* fullTextSearch((f) => read(client, f), {
        ...REQUEST,
        query,
      });
      const expected = hitsWithItems(client, plain);
      expect(expected.length).toBeGreaterThan(0);
      expect(hits).toEqual(expected);
      expect(events.length).toBeGreaterThan(2 * itemReads.length + 2);
      expect(events).toEqual(
        Array.from({ length: events.length / 2 }, () => [
          "pause",
          "read",
        ]).flat(),
      );
      expect(itemReads).toEqual(
        Array.from({ length: Math.ceil(expected.length / 50) }, (_, chunk) =>
          Math.min(50, expected.length - chunk * 50),
        ),
      );
    }).pipe(Effect.scoped),
);
