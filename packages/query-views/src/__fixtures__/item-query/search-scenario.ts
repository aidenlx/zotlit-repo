import { DatabaseSync } from "node:sqlite";

import { Effect, Exit, Layer, Stream } from "effect";
import type { Scope } from "effect";

import { SCENARIO_LIBRARIES, openScenarioDatabase } from "@zotlit/db-testing/scenario";
import type { ZoteroDatabase, ZoteroWriteDatabase } from "@zotlit/db";
import { connectClient } from "@zotlit/db/client/node";
import type { NodeDatabaseClient } from "@zotlit/db/client/node";
import { ItemQueryDatabase } from "@zotlit/db/item-query";
import {
  followLocalSearchIndex,
  writeLocalSearchStep,
  writeLocalUnitStep,
} from "@zotlit/db/search";
import type {
  FoundUnits,
  ItemQueryRequest,
  QueryDataset,
  QueryResult,
} from "@zotlit/item-query";
import { collectQuery, ItemQuerySearch } from "@zotlit/item-query";
import { cannotFail } from "@zotlit/shared/cannot-fail";
import {
  FIXTURE_LIBRARY,
  searchSource,
  withSearchTokenizer,
} from "@zotlit/zotero-reads/__fixtures__/full-text-search.ts";
import {
  inProcessClient,
  sharedClientOpener,
} from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import { MY_LIBRARY_SCOPE } from "@zotlit/zotero-reads/contract/library-scope.ts";
import { Connection, layerRcRef } from "@zotlit/zotero-reads/worker/connection.ts";
import type { QueryJobRunner } from "@zotlit/zotero-reads/worker/handlers.ts";
import type { ItemSearch } from "@zotlit/zotero-reads/worker/item-search.ts";
import { layerFullTextItemSearch } from "@zotlit/zotero-reads/worker/item-search.ts";
import { withItemQueryScheduler } from "@zotlit/zotero-reads/worker/item-scan.ts";

import { QUERY_COMMAND } from "#worker/item-query/contract.ts";

export { FIXTURE_LIBRARY };

export const SCENARIO_SEARCH_LIBRARIES = [
  SCENARIO_LIBRARIES.personal,
  SCENARIO_LIBRARIES.group,
] as const;

const PERSONAL = SCENARIO_LIBRARIES.personal.libraryID;
const GROUP = SCENARIO_LIBRARIES.group.libraryID;

/** Abstracts of the search scenario, by key and Library. */
export const SCENARIO_ABSTRACTS: readonly (readonly [key: string, libraryID: number, text: string])[] = [
  ["BK2MNTH2", PERSONAL, "Random sampling for everyone, with samples drawn by lot."],
  ["CNF2TEXT", PERSONAL, "A literature review of forthcoming results and their data."],
  ["RPT2NDTE", PERSONAL, "Review: literature on labs. 本文的研究方法与数据库"],
  ["ALS2CNFL", PERSONAL, "A methodology note on aliases."],
  ["UNI2CDE2", PERSONAL, "We draw a sample from the database."],
  ["TIE2AAAA", PERSONAL, "An exact replication."],
  ["GRP2BK22", GROUP, "An exact count of group books."],
];

/** The text and the comment that the search scenario gives to annotations of the scenario database. */
export const SCENARIO_ANNOTATION_TEXTS: readonly (readonly [
  key: string,
  libraryID: number,
  change: { readonly text?: string; readonly comment?: string },
])[] = [
  ["ANN2HGHT", PERSONAL, { comment: "sampling bias in the review" }],
  ["ANN2UNDR", PERSONAL, { comment: "methodical reading" }],
  ["ANN2NOTE", PERSONAL, { comment: "drawn from the archive" }],
  ["ANL2TEXT", PERSONAL, { comment: "研究方法的笔记" }],
  ["ANL2UNDR", PERSONAL, { text: "数据的研究方法" }],
  ["ANN2GRUP", GROUP, { comment: "see the literature review, an exact quote" }],
  ["ANN2SOLO", PERSONAL, { comment: "solitary marginalia" }],
  ["ANN2GONE", PERSONAL, { comment: "sampling under the trash" }],
  ["ANN2DEAD", PERSONAL, { comment: "sampling in an old file" }],
];

/** A highlight that the search scenario adds beside ANN2GRUP, on the PDF of the group copy of ART2FULL. */
export const SCENARIO_NEW_ANNOTATION = {
  key: "ANN2CJK2",
  libraryID: GROUP,
  modelKey: "ANN2GRUP",
  text: "研究方法综述",
} as const;

function seedSearchTexts(sqlite: DatabaseSync): void {
  const itemID = (key: string, libraryID: number) => {
    const row = sqlite
      .prepare("select itemID from items where key = ? and libraryID = ?")
      .get(key, libraryID) as { itemID: number } | undefined;
    if (!row) throw new Error(`the scenario database has no item ${key} in Library ${libraryID}`);
    return row.itemID;
  };
  const abstractField = sqlite
    .prepare("select fieldID from fieldsCombined where fieldName = 'abstractNote'")
    .get() as { fieldID: number };
  for (const [key, libraryID, text] of SCENARIO_ABSTRACTS) {
    const { lastInsertRowid } = sqlite
      .prepare("insert into itemDataValues (value) values (?)")
      .run(text);
    sqlite
      .prepare("insert into itemData (itemID, fieldID, valueID) values (?, ?, ?)")
      .run(itemID(key, libraryID), abstractField.fieldID, lastInsertRowid);
  }
  for (const [key, libraryID, change] of SCENARIO_ANNOTATION_TEXTS) {
    const id = itemID(key, libraryID);
    if (change.text !== undefined)
      sqlite.prepare("update itemAnnotations set text = ? where itemID = ?").run(change.text, id);
    if (change.comment !== undefined)
      sqlite
        .prepare("update itemAnnotations set comment = ? where itemID = ?")
        .run(change.comment, id);
  }
  const added = SCENARIO_NEW_ANNOTATION;
  const model = itemID(added.modelKey, added.libraryID);
  const copy = (table: string, set: string, ...values: (string | number)[]) =>
    sqlite.exec(`create temp table copied as select * from ${table} where itemID = ${model};
      update temp.copied set ${set};
      insert into ${table} select * from temp.copied;
      drop table temp.copied`.replaceAll("?", () => {
        const value = values.shift()!;
        return typeof value === "number" ? String(value) : `'${value.replaceAll("'", "''")}'`;
      }));
  const { next } = sqlite.prepare("select max(itemID) + 1 as next from items").get() as {
    next: number;
  };
  copy("items", "itemID = ?, key = ?", next, added.key);
  copy("itemAnnotations", "itemID = ?, text = ?, comment = ''", next, added.text);
}

export interface SearchDatabase extends Disposable {
  readonly sqlite: DatabaseSync;
  readonly db: NodeDatabaseClient;
}

/**
 * A copy of the scenario database with annotations, the texts of the search scenario, and the
 * Search Tokenizer. The real writers build its item index and its unit index in the same file, as
 * the Web Library Replica holds them.
 */
export function openSearchDatabase(): SearchDatabase {
  const bytes = (() => {
    using scenario = openScenarioDatabase((sqlite) => sqlite, { annotations: true });
    return scenario.sqlite.serialize();
  })();
  using stack = new DisposableStack();
  const sqlite = stack.adopt(
    new DatabaseSync(":memory:", { allowExtension: true }),
    (opened) => opened.close(),
  );
  sqlite.deserialize(bytes);
  withSearchTokenizer(sqlite);
  seedSearchTexts(sqlite);
  const db = connectClient(sqlite);
  const client: ZoteroDatabase = db;
  // the fixture builds the search indexes on the client of its test database
  const writer = client as ZoteroWriteDatabase;
  const follow = followLocalSearchIndex(writer, searchSource(db));
  while (writeLocalSearchStep(writer, follow, 500) > 0);
  while (writeLocalUnitStep(writer) > 0);
  const held = stack.move();
  return { sqlite, db, [Symbol.dispose]: () => held.dispose() };
}

/**
 * Hold the unit index as a build that has reached this Item ID: the units of later Items are not
 * written yet, as in a Web Library Replica that builds its unit index.
 */
export function holdUnitBuild(sqlite: DatabaseSync, throughItemID: number): void {
  const through = Math.trunc(throughItemID);
  sqlite.exec(`delete from unitIndex where rowid in (select unitID from unitIndexUnits where itemID > ${through});
    delete from unitIndexUnits where itemID > ${through};
    insert into unitIndexMeta (key, value) values ('cursor', ${through})`);
}

export function indexedKeyOf(sqlite: DatabaseSync, itemID: number): string {
  const row = sqlite
    .prepare(
      `select i.key, g.groupID from items as i left join groups as g on g.libraryID = i.libraryID
        where i.itemID = ?`,
    )
    .get(itemID) as { key: string; groupID: number | null } | undefined;
  if (!row) throw new Error(`the search database has no item ${itemID}`);
  return row.groupID === null ? row.key : `${row.key}g${row.groupID}`;
}

export type SearchRequest = Omit<ItemQueryRequest, "libraries"> &
  Partial<Pick<ItemQueryRequest, "libraries">>;

export interface SearchAnswer {
  readonly exit: Exit.Exit<QueryResult, unknown>;
  /** Each answer of the search port to the query, in the order of the calls. */
  readonly found: readonly FoundUnits[];
}

export interface SearchReads {
  readonly query: (
    dataset: QueryDataset,
    request: SearchRequest,
  ) => Effect.Effect<SearchAnswer>;
}

type ItemIndexState = Effect.Success<
  NonNullable<Connection["Service"]["searchIndex"]>["state"]
>;

export interface SearchReadsOptions {
  readonly itemSearch?: Layer.Layer<ItemSearch, never, Connection>;
  /** The state of the item index that the connection reports; none reports no state. */
  readonly itemIndex?: ItemIndexState;
}

const ATTACHMENT_PATHS = { dataDir: "/zotero", baseAttachmentPath: null };
const VAULT = { name: "Research", path: "/vaults/research" };

/**
 * The ZoteroReads Worker in process over the search database. A Query View job goes through the
 * ItemQuery handler, which borrows the connection and gives the job its client and the search
 * port of ItemSearch. The job runner of the fixture runs ZotLit Query on them with the services
 * that the job runner of query-views provides, and records each answer of the search port.
 */
export const searchReads = Effect.fnUntraced(function* (
  db: NodeDatabaseClient,
  options: SearchReadsOptions = {},
): Effect.fn.Return<SearchReads, never, Scope.Scope> {
  const pending = new Map<
    string,
    { readonly dataset: QueryDataset; readonly request: SearchRequest; answer?: SearchAnswer }
  >();
  const runner: QueryJobRunner = {
    run: (job, read) =>
      Effect.gen(function* () {
        const entry = pending.get(job.id)!;
        const found: FoundUnits[] = [];
        const search = read.search;
        const port = search && {
          find: (request: Parameters<typeof search.find>[0]) =>
            Effect.tap(search.find(request), (units) =>
              Effect.sync(() => found.push(units)),
            ),
        };
        const exit = yield* Effect.exit(
          collectQuery(entry.dataset, {
            libraries: SCENARIO_SEARCH_LIBRARIES,
            ...entry.request,
          }).pipe(
            Effect.provideService(ItemQueryDatabase, {
              client: read.client,
              budgetBytes: read.budgetBytes,
              libraryRevision: read.libraryRevision,
              ...(read.recentRows && { recentRows: read.recentRows }),
            }),
            Effect.provideService(ItemQuerySearch, port ?? null),
            withItemQueryScheduler,
          ),
        );
        entry.answer = { exit, found };
        return { command: job.command };
      }),
    answer: () => Stream.empty,
    cancelled: (job) => ({ command: job.command }),
  };
  const shared = layerRcRef(sharedClientOpener(db));
  const { itemIndex } = options;
  const connection =
    itemIndex === undefined
      ? shared
      : Layer.effect(Connection)(
          Effect.map(Connection, (opened) =>
            Connection.of({
              ...opened,
              searchIndex: { state: Effect.succeed(itemIndex), changes: Stream.empty },
            }),
          ),
        ).pipe(Layer.provide(shared));
  const reads = yield* inProcessClient(connection, {
    queryJobs: runner,
    itemSearch: options.itemSearch ?? layerFullTextItemSearch({ slipTerms: 8 }),
  });
  let jobs = 0;
  return {
    query: (dataset, request) =>
      Effect.gen(function* () {
        const id = `search-${++jobs}`;
        const entry = { dataset, request } as {
          readonly dataset: QueryDataset;
          readonly request: SearchRequest;
          answer?: SearchAnswer;
        };
        pending.set(id, entry);
        yield* reads
          .ItemQuery({
            job: {
              command: QUERY_COMMAND,
              schema: false,
              view: { from: dataset.id },
              id,
              vault: VAULT,
              scope: MY_LIBRARY_SCOPE,
              attachmentPaths: ATTACHMENT_PATHS,
            },
          })
          .pipe(
            Effect.ensuring(Effect.sync(() => pending.delete(id))),
            cannotFail("the in-process Worker answers each Query View job of the fixture"),
          );
        return entry.answer!;
      }),
  };
});

/** The rows of a successful answer, by Indexed Key. */
export function answeredRows({ exit }: SearchAnswer): string[] {
  if (Exit.isFailure(exit)) throw new Error(`the query failed: ${String(exit.cause)}`);
  return (exit.value.rows ?? []).map((row) => row.indexedKey);
}

export function answeredResult({ exit }: SearchAnswer): QueryResult {
  if (Exit.isFailure(exit)) throw new Error(`the query failed: ${String(exit.cause)}`);
  return exit.value;
}
