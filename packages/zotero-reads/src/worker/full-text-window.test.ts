import type { MatchRulePaper } from "#__fixtures__/match-rules.ts";
import { it } from "@effect/vitest";
import { Context, Effect, Layer } from "effect";
import { describe, expect } from "vitest";

import type { ZoteroDatabase } from "@zotlit/db";

import { Connection } from "./connection.ts";
import type { FullTextRequest } from "./full-text.ts";
import { fullTextSearch } from "./full-text.ts";

import {
  MATCH_RULE_PAPERS,
  MATCH_RULE_QUERIES,
  matchRuleSeed,
} from "#__fixtures__/match-rules.ts";
import { mobileWebApiSource, seededApi } from "#__fixtures__/web-api.ts";

const paper = (
  key: string,
  {
    title,
    creator,
    venue,
    modified,
  }: Record<"title" | "creator" | "venue" | "modified", string>,
): MatchRulePaper => ({
  key,
  itemType: "journalArticle",
  title,
  creators: [["Ada", creator]],
  year: "1990",
  venue,
  court: null,
  citationKey: `ck${key.toLowerCase()}`,
  language: "en",
  modified,
});

const twin = (key: string, modified: string) =>
  paper(key, {
    title: "Tidepool census ledgers",
    creator: "Pellow",
    venue: "Littoral Notes",
    modified,
  });

const TWINS = [
  twin("TWNZZZZ2", "2030-01-01 00:00:00"),
  twin("TWNZZZZ3", "2020-01-01 00:00:00"),
  twin("TWNZZZZ4", "2010-01-01 00:00:00"),
];

const strong = (key: string) =>
  paper(key, {
    title: "Quorn estuary survey",
    creator: "Quorn",
    venue: "Quorn Papers",
    modified: "2005-01-01 00:00:00",
  });

const IN_GROUP = ["GRPZZZZ2", "GRPZZZZ3"];

const WEAK = paper("LBRZZZZ2", {
  title: "Salt marsh accounts",
  creator: "Marsh",
  venue: "Quorn Society Bulletin",
  modified: "2005-01-01 00:00:00",
});

const SEED = `${matchRuleSeed([...MATCH_RULE_PAPERS, ...TWINS, ...IN_GROUP.map(strong), WEAK])}
  insert into libraries (libraryID, type, version, clientVersion) values (2, 'group', 1, 1);
  insert into groups (groupID, libraryID, name, description, version) values (7, 2, 'Lab', '', 1);
  update items set libraryID = 2 where key in (${IN_GROUP.map((key) => `'${key}'`).join(", ")});`;

const searched = (
  db: ZoteroDatabase,
  request: Partial<FullTextRequest> & Pick<FullTextRequest, "query">,
) =>
  Effect.runSync(
    fullTextSearch((f) => Effect.sync(() => f(db)), {
      libraryIDs: [1],
      limit: 50,
      slipTerms: 8,
      ...request,
    }),
  ).map((hit) => hit.key);

const withDatabase = <A>(use: (db: ZoteroDatabase) => A) =>
  Effect.gen(function* () {
    const context = yield* Layer.build(
      mobileWebApiSource(seededApi(SEED, { userID: 42, username: "reader" })),
    );
    const connection = Context.get(context, Connection);
    yield* connection.refresh;
    const db = yield* connection.borrow;
    return use(db);
  }).pipe(Effect.scoped);

describe("the ranked window of a full-text search", () => {
  it.live(
    "gives the answer of the full ranked statement for each match rule",
    () =>
      withDatabase((db) => {
        for (const { query } of MATCH_RULE_QUERIES)
          expect(searched(db, { query }), query).toEqual(
            searched(db, { query, rankWindow: 0 }),
          );
      }),
  );

  it.live(
    "runs the full ranked statement when other Libraries fill the window",
    () =>
      withDatabase((db) => {
        expect(
          searched(db, { query: "quorn", libraryIDs: [1, 2], rankWindow: 2 }),
        ).toEqual([...IN_GROUP.toReversed(), "LBRZZZZ2"]);
        expect(searched(db, { query: "quorn", rankWindow: 2 })).toEqual([
          "LBRZZZZ2",
        ]);
      }),
  );

  it.live(
    "orders equal ranks by the newest Item ID on both paths, also at the edge of the window",
    () =>
      withDatabase((db) => {
        const newest = ["TWNZZZZ4", "TWNZZZZ3"];
        expect(
          searched(db, { query: "pellow", limit: 2, rankWindow: 2 }),
        ).toEqual(newest);
        expect(
          searched(db, { query: "pellow", limit: 2, rankWindow: 0 }),
        ).toEqual(newest);
        expect(searched(db, { query: "pellow", rankWindow: 300 })).toEqual([
          ...newest,
          "TWNZZZZ2",
        ]);
      }),
  );
});
