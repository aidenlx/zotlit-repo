import { it } from "@effect/vitest";
import { Effect, Exit, Tracer } from "effect";
import { inspect } from "node:util";
import { beforeAll, expect } from "vitest";

import { openScenarioDatabase } from "@zotlit/db-testing/scenario";
import { connectClient } from "@zotlit/db/client/node";
import {
  ItemQueryDatabase,
  ItemQueryStatementMeter,
  ItemQueryStatementObserver,
} from "@zotlit/db/item-query";
import { nameDictionary } from "@zotlit/item-query";
import { captureLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";
import type { SqliteDriver } from "@zotlit/sqlite";
import { SqliteDatabase } from "@zotlit/sqlite";
import { nodeDriver } from "@zotlit/sqlite/node";
import type { DecodedQuery } from "@zotlit/zotero-reads/contract/query-codec.ts";

import type { AnswerJob } from "./answer.ts";

import { answerText } from "#__fixtures__/item-query/answer-text.ts";

const WORD = "zqxprivate";

const scenario = openScenarioDatabase(connectClient);
beforeAll(() => {
  scenario.sqlite.exec(`
    update groups set name = '${WORD} ' || name;
    update tags set name = '${WORD} ' || name;
    update collections set collectionName = '${WORD} ' || collectionName;
    update itemDataValues set value = '${WORD} ' || value where valueID in
      (select valueID from itemData join fieldsCombined using (fieldID) where fieldName = 'title');
    create table itemIndexItems (itemID integer primary key, libraryID integer not null, key text not null, activity integer);
    insert into itemIndexItems select itemID, libraryID, key, itemID from items;
  `);
  return () => scenario.close();
});

const query = (request: Partial<DecodedQuery>): AnswerJob => ({
  command: "zotlit:query",
  schema: false,
  dataset: "items",
  scope: { mode: "all" },
  uses: { ART2FULL: 1 },
  query: {
    from: "items",
    libraries: null,
    limit: 5,
    format: "json",
    ...request,
  },
});
const values = (kind: "tags" | "collections"): AnswerJob => ({
  command: "zotlit:query-values",
  schema: false,
  scope: { mode: "all" },
  values: { kind, match: WORD, libraries: null, limit: 10 },
});
const newest = (field: string) =>
  query({ sort: [{ field, direction: "desc" }] });

const JOBS: Readonly<Record<string, readonly [AnswerJob, shape: object]>> = {
  "a filter, a group and a formula": [
    query({
      filter: `title.contains("${WORD}") && !tags.contains("${WORD}")`,
      group: "tags[].name",
      fields: ["title", "collections", "formula.note"],
      formulas: nameDictionary([["note", `title + " ${WORD}"`]]),
      sort: [{ field: "title", direction: "asc" }],
    }),
    { parts: ["filter", "group", "fields", "formulas", "sort"] },
  ],
  "a search": [query({ search: `${WORD} tag:${WORD}` }), { parts: ["search"] }],
  "the newest papers": [newest("dateModified"), { parts: ["sort"] }],
  "the library page": [newest("lastActivity"), { parts: ["sort"] }],
  "the tags": [values("tags"), { values: "tags" }],
  "the collections": [values("collections"), { values: "collections" }],
};

const env = {
  wordSearch: "none",
  identity: Effect.succeed({
    vault: { name: "Research", path: "/vaults/research" },
    source: {
      kind: "file" as const,
      id: "source-1",
      databasePath: "/zotero/zotero.sqlite",
    },
  }),
} as const;

const throwing = (error: Error): never => {
  throw error;
};

const FAILURES = {
  storage: "ItemQueryDatabaseError < Error 10",
  row: "ItemQueryDatabaseError < SyntaxError",
  defect: "TypeError",
} as const;

/** Answers the job, with the failure in the read of the number `failAt`. */
const answerWith = Effect.fnUntraced(function* (
  failure: keyof typeof FAILURES,
  job: AnswerJob,
  failAt: number,
) {
  let reads = 0;
  const readers: string[] = [];
  const fails = (kind: typeof failure) =>
    failure === kind && ++reads === failAt;
  const driver = nodeDriver(scenario.sqlite);
  const step = <A>(read: () => A): A => {
    if (fails("storage"))
      throwing(Object.assign(new Error("disk I/O error"), { errcode: 10 }));
    return read();
  };
  const failing: SqliteDriver = {
    all: (text, bound) => step(() => driver.all(text, bound)),
    get: (text, bound) => step(() => driver.get(text, bound)),
    run: (text, bound) => step(() => driver.run(text, bound)),
  };
  using logs = captureLogRecords();
  const spans: Tracer.Span[] = [];
  const exit = yield* answerText(job, env).pipe(
    Effect.provideService(ItemQueryStatementMeter, (read) => {
      const rows = read();
      if (fails("row")) JSON.parse(`${WORD} ${inspect(rows)}`);
      return rows;
    }),
    Effect.provideService(ItemQueryStatementObserver, ({ reader, rows }) => {
      readers.push(reader);
      if (fails("defect")) throwing(new TypeError(`${WORD} ${inspect(rows)}`));
    }),
    Effect.provideService(ItemQueryDatabase, {
      client: new SqliteDatabase(failing),
      budgetBytes: 65_536,
      recentRows: true,
    }),
    Effect.withTracer(
      Tracer.make({
        span(options) {
          const span = new Tracer.NativeSpan(options);
          spans.push(span);
          return span;
        },
      }),
    ),
    Effect.exit,
  );
  const left = inspect(
    [logs.records, spans, Exit.isFailure(exit) ? exit.cause : null],
    { depth: null, showHidden: true, maxStringLength: null },
  );
  return { exit, reads, readers, left, logged: logs.records.at(-1) };
});

it.effect.each(
  Object.entries(JOBS).flatMap(([name, [job, shape]]) =>
    (["storage", "row", "defect"] as const).map((failure) => ({
      name,
      job,
      shape,
      failure,
    })),
  ),
)(
  "$name: a $failure failure of any read leaves no private word in a log, a span or a defect",
  ({ name, job, shape, failure }) =>
    Effect.gen(function* () {
      const { exit, reads, readers } = yield* answerWith(failure, job, 0);
      expect(Exit.getSuccess(exit)).toMatchObject({
        value: expect.stringContaining('"ok": true') as string,
      });
      if (name === "the newest papers")
        expect(readers).toContain("top-papers-by-date");
      if (name === "the library page")
        expect(readers).toContain("top-papers-by-activity");
      expect(reads).toBeGreaterThan(2);
      for (let failAt = 1; failAt <= reads; failAt++) {
        const { left, logged } = yield* answerWith(failure, job, failAt);
        expect(left).not.toContain(WORD);
        expect(logged?.properties).toMatchObject({
          query: shape,
          failure: {
            errors: FAILURES[failure],
            ...(failure !== "defect" && {
              statement: expect.any(String) as string,
              reader: expect.any(String) as string,
            }),
          },
        });
      }
    }),
);
