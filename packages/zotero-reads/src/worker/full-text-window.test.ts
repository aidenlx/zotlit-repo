import type { MatchRulePaper } from "#__fixtures__/match-rules.ts";
import { it } from "@effect/vitest";
import { Context, Effect, Layer } from "effect";
import { DatabaseSync } from "node:sqlite";
import { describe, expect } from "vitest";

import type { ZoteroDatabase } from "@zotlit/db";
import { createFixtureSchema } from "@zotlit/db-testing";
import { connectClient } from "@zotlit/db/client/node";
import {
  followLocalSearchIndex,
  writePendingSearchRecords,
} from "@zotlit/db/search";

import { Connection } from "./connection.ts";
import type { FullTextRequest, NewestPaths } from "./full-text.ts";
import { fullTextSearch } from "./full-text.ts";

import {
  FIXTURE_LIBRARY,
  searchSource,
  withSearchTokenizer,
} from "#__fixtures__/full-text-search.ts";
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

const BROAD = ["BRDZZZZ2", "BRDZZZZ3", "BRDZZZZ4", "BRDZZZZ5"];

const BROAD_PAPERS = BROAD.map((key, index) =>
  paper(key, {
    title: `Zqoral ledger ${index}`,
    creator: "Vennick",
    venue: "Fen Notes",
    modified: `${2040 - index * 10}-01-01 00:00:00`,
  }),
);

const BROAD_IN_GROUP = ["BRDZZZZ6", "BRDZZZZ7"];

const WEAK = paper("LBRZZZZ2", {
  title: "Salt marsh accounts",
  creator: "Marsh",
  venue: "Quorn Society Bulletin",
  modified: "2005-01-01 00:00:00",
});

const SEED = `${matchRuleSeed([...MATCH_RULE_PAPERS, ...TWINS, ...IN_GROUP.map(strong), WEAK, ...BROAD_PAPERS, ...BROAD_IN_GROUP.map((key) => ({ ...BROAD_PAPERS[0]!, key, citationKey: `ck${key.toLowerCase()}` }))])}
  insert into libraries (libraryID, type, version, clientVersion) values (2, 'group', 1, 1);
  insert into groups (groupID, libraryID, name, description, version) values (7, 2, 'Lab', '', 1);
  update items set libraryID = 2 where key in (${[...IN_GROUP, ...BROAD_IN_GROUP].map((key) => `'${key}'`).join(", ")});`;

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
        ).toEqual([...IN_GROUP, "LBRZZZZ2"]);
        expect(searched(db, { query: "quorn", rankWindow: 2 })).toEqual([
          "LBRZZZZ2",
        ]);
      }),
  );

  it.live(
    "orders equal ranks by the last modified Item first on both paths, also at the edge of the window",
    () =>
      withDatabase((db) => {
        const latest = ["TWNZZZZ2", "TWNZZZZ3"];
        expect(
          searched(db, { query: "pellow", limit: 2, rankWindow: 2 }),
        ).toEqual(latest);
        expect(
          searched(db, { query: "pellow", limit: 2, rankWindow: 0 }),
        ).toEqual(latest);
        expect(searched(db, { query: "pellow", rankWindow: 300 })).toEqual([
          ...latest,
          "TWNZZZZ4",
        ]);
      }),
  );
});

describe("the fallback of the ranked window", () => {
  it.live(
    "answers from a full window when its last score is better than the worst score of the window, and runs the full ranked statement when the two are equal",
    () =>
      withDatabase((db) => {
        const request = { query: "quorn", libraryIDs: [1, 2] };
        const open = readsOf(db, { ...request, rankWindow: 300 });
        const inside = readsOf(db, { ...request, limit: 2, rankWindow: 3 });
        const edge = readsOf(db, { ...request, limit: 3, rankWindow: 3 });
        expect(open.keys).toEqual([...IN_GROUP, "LBRZZZZ2"]);
        expect(inside.keys).toEqual(IN_GROUP);
        expect(inside.reads).toBe(open.reads);
        expect(edge.keys).toEqual(open.keys);
        expect(edge.reads).toBe(open.reads + 1);
      }),
  );
});

const SPARSE = { sparse: 1_000_000, window: 100, budget: 1_000_000 };
const DENSE = [1, 2, 100].map((window) => ({
  sparse: 0,
  window,
  budget: 1_000_000,
}));

const readsOf = (db: ZoteroDatabase, request: Partial<FullTextRequest>) => {
  let reads = 0;
  const keys = Effect.runSync(
    fullTextSearch(
      (f) =>
        Effect.sync(() => {
          reads += 1;
          return f(db);
        }),
      { query: "zq", libraryIDs: [1], limit: 50, slipTerms: 8, ...request },
    ),
  ).map((hit) => hit.key);
  return { keys, reads };
};

describe("the newest matches of a broad full-text search", () => {
  it.live(
    "lists the matches of a short prefix newest modified first on the sparse and the dense path",
    () =>
      withDatabase((db) => {
        for (const newestPaths of [SPARSE, ...DENSE]) {
          const paths = JSON.stringify(newestPaths);
          expect(searched(db, { query: "zq", newestPaths }), paths).toEqual(
            BROAD,
          );
          expect(
            searched(db, { query: "zq", libraryIDs: [1, 2], newestPaths }),
            paths,
          ).toEqual([BROAD[0], ...BROAD_IN_GROUP, ...BROAD.slice(1)]);
          expect(
            searched(db, { query: "zq", limit: 3, newestPaths }),
            paths,
          ).toEqual(BROAD.slice(0, 3));
          expect(
            searched(db, { query: "zq", libraryIDs: [2], newestPaths }),
            paths,
          ).toEqual(BROAD_IN_GROUP);
        }
      }),
  );

  it.live(
    "gives the answer of the sparse path on the dense path for each match rule",
    () =>
      withDatabase((db) => {
        for (const { query } of MATCH_RULE_QUERIES)
          for (const newestPaths of DENSE)
            expect(
              searched(db, { query, libraryIDs: [1, 2], newestPaths }),
              `${query} ${JSON.stringify(newestPaths)}`,
            ).toEqual(
              searched(db, { query, libraryIDs: [1, 2], newestPaths: SPARSE }),
            );
      }),
  );
});

describe("the window budget of a broad full-text search", () => {
  it.live(
    "reads the rest of a scoped search with the sparse statement when the walk spends its budget",
    () =>
      withDatabase((db) => {
        const scoped = { libraryIDs: [2] };
        const sparse = readsOf(db, { ...scoped, newestPaths: SPARSE });
        const spent = readsOf(db, {
          ...scoped,
          newestPaths: { sparse: 0, window: 1, budget: 1 },
        });
        const walked = readsOf(db, {
          ...scoped,
          newestPaths: { sparse: 0, window: 1, budget: 1_000_000 },
        });
        expect(sparse.keys).toEqual(BROAD_IN_GROUP);
        expect(spent.keys).toEqual(BROAD_IN_GROUP);
        expect(walked.keys).toEqual(BROAD_IN_GROUP);
        expect(spent.reads).toBe(sparse.reads + 1);
        expect(walked.reads).toBeGreaterThan(spent.reads);
      }),
  );
});

const plansOf = (
  request: Partial<FullTextRequest> & Pick<FullTextRequest, "query">,
  keys: readonly string[],
  kept: (statement: string) => boolean,
) => {
  using sqlite = new DatabaseSync(":memory:", { allowExtension: true });
  withSearchTokenizer(sqlite);
  createFixtureSchema(sqlite);
  sqlite.exec(SEED);
  const statements: string[] = [];
  const db = connectClient(sqlite, {
    logger: {
      logQuery: (query) => {
        if (kept(query)) statements.push(query);
      },
    },
  });
  followLocalSearchIndex(db, searchSource(db));
  while (writePendingSearchRecords(db, 500) > 0);
  statements.length = 0;
  expect(searched(db, request)).toEqual(keys);
  return [...new Set(statements)].map((statement) =>
    sqlite
      .prepare(`explain query plan ${statement}`)
      .all()
      .map((row) => String(row.detail)),
  );
};

const broadPlans = (newestPaths: NewestPaths) =>
  plansOf(
    { query: "zq", newestPaths },
    BROAD,
    (statement) =>
      statement.includes("from itemIndexItems") ||
      statement.includes("from itemIndex as s"),
  );

const rankedPlans = (rankWindow: number) =>
  plansOf({ query: "quorn", rankWindow }, ["LBRZZZZ2"], (statement) =>
    statement.includes("bm25("),
  );

describe.skipIf(FIXTURE_LIBRARY === null)(
  `the statements of a ranked full-text search${FIXTURE_LIBRARY === null ? " (skipped: no Search Tokenizer library for this host)" : ""}`,
  () => {
    it("opens one sorter and no other temp table in the window statement and in the full statement", () => {
      const plans = [...rankedPlans(300), ...rankedPlans(0)];
      expect(plans).toHaveLength(3);
      for (const plan of plans) {
        expect(
          plan.filter((detail) => detail.includes("TEMP B-TREE")),
          plan.join("\n"),
        ).toHaveLength(1);
        expect(plan.join("\n")).not.toMatch(/MATERIALIZE/u);
      }
    });
  },
);

describe.skipIf(FIXTURE_LIBRARY === null)(
  `the statements of a broad full-text search${FIXTURE_LIBRARY === null ? " (skipped: no Search Tokenizer library for this host)" : ""}`,
  () => {
    it("reads a sparse match set from the full-text index", () => {
      const [plan, ...rest] = broadPlans(SPARSE);
      expect(rest).toEqual([]);
      expect(plan![0]).toMatch(/^SCAN s VIRTUAL TABLE INDEX/u);
    });

    it("walks the modified index in windows and seeks each row in the full-text index on the dense path", () => {
      const plans = broadPlans({ sparse: 0, window: 2, budget: 1_000_000 });
      const walks = plans.filter((plan) =>
        plan.some((detail) => detail.includes("EXISTS")),
      );
      expect(walks.length).toBeGreaterThan(1);
      for (const walk of walks) {
        expect(walk[0]).toMatch(/^SEARCH d USING INDEX itemIndexModified/u);
        expect(walk.find((detail) => detail.includes("VIRTUAL TABLE"))).toMatch(
          /INDEX 0:=M/u,
        );
      }
      expect(
        plans
          .flat()
          .filter(
            (detail) =>
              detail.includes("TEMP B-TREE") && !detail.includes("LAST TERM"),
          ),
      ).toEqual([]);
    });
  },
);
