import { DatabaseSync } from "node:sqlite";

import { Effect, Exit, Layer, Stream } from "effect";
import type { Scope } from "effect";

import { SCENARIO_LIBRARIES, openScenarioDatabase } from "@zotlit/db-testing/scenario";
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
  SearchRequest as PortRequest,
} from "@zotlit/item-query";
import {
  collectQuery,
  ItemQuerySearch,
  ItemQueryTuning,
} from "@zotlit/item-query";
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

export const SCENARIO_ABSTRACTS: readonly (readonly [key: string, libraryID: number, text: string])[] = [
  ["BK2MNTH2", PERSONAL, "Random sampling for everyone, with samples drawn by lot."],
  ["CNF2TEXT", PERSONAL, "A literature review of forthcoming results and their data."],
  ["RPT2NDTE", PERSONAL, "Review: literature on labs. 本文的研究方法与数据库"],
  ["ALS2CNFL", PERSONAL, "A methodology note on aliases."],
  ["UNI2CDE2", PERSONAL, "We draw a sample from the database."],
  ["TIE2AAAA", PERSONAL, "An exact replication."],
  ["GRP2BK22", GROUP, "An exact count of group books."],
];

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

const SCENARIO_NOTES: readonly (readonly [key: string, libraryID: number, note: string])[] = [
  [
    "NTE2CHLD",
    PERSONAL,
    '<div class="zotero-note znv1"><div data-schema-version="9"><h1>Reading note</h1><p>Sampling in the <strong>literature review</strong> &amp; 研究方法 <a href="https://example.org/methodology">see</a></p></div></div>',
  ],
  [
    "NTE2GRUP",
    GROUP,
    '<div class="zotero-note znv1"><div data-schema-version="9"><p>A close <em>reading</em> of the group</p></div></div>',
  ],
];

const SCENARIO_NOTE_TAG = { key: "NTE2CHLD", libraryID: PERSONAL, tag: "margin" } as const;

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
  for (const [key, libraryID, note] of SCENARIO_NOTES)
    sqlite.prepare("update itemNotes set note = ? where itemID = ?").run(note, itemID(key, libraryID));
  const { lastInsertRowid: tagID } = sqlite
    .prepare("insert into tags (name) values (?)")
    .run(SCENARIO_NOTE_TAG.tag);
  sqlite
    .prepare("insert into itemTags (itemID, tagID, type) values (?, ?, 0)")
    .run(itemID(SCENARIO_NOTE_TAG.key, SCENARIO_NOTE_TAG.libraryID), tagID);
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
  const follow = followLocalSearchIndex(db, searchSource(db));
  while (writeLocalSearchStep(db, follow, 500) > 0);
  while (writeLocalUnitStep(db) > 0);
  const held = stack.move();
  return { sqlite, db, [Symbol.dispose]: () => held.dispose() };
}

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
  readonly found: readonly FoundUnits[];
  readonly asked: readonly PortRequest[];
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
  readonly itemIndex?: ItemIndexState;
  readonly beforeReadBelow?: Effect.Effect<void>;
  readonly tuning?: Partial<Effect.Success<typeof ItemQueryTuning>>;
}

const ATTACHMENT_PATHS = { dataDir: "/zotero", baseAttachmentPath: null };
const VAULT = { name: "Research", path: "/vaults/research" };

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
        const asked: PortRequest[] = [];
        const search = read.search;
        const record = (units: FoundUnits) =>
          Effect.sync(() => found.push(units));
        const port = search && {
          ...search,
          find: (request: PortRequest) =>
            Effect.suspend(() => {
              asked.push(request);
              return Effect.tap(search.find(request), record);
            }),
          findNext: (...below: Parameters<typeof search.findNext>) =>
            Effect.andThen(
              options.beforeReadBelow ?? Effect.void,
              Effect.tap(search.findNext(...below), record),
            ),
          marks: search.marks,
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
            Effect.provideService(ItemQueryTuning, {
              ...(yield* ItemQueryTuning),
              ...options.tuning,
            }),
            withItemQueryScheduler,
          ),
        );
        entry.answer = { exit, found, asked };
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

export function answeredRows({ exit }: SearchAnswer): string[] {
  if (Exit.isFailure(exit)) throw new Error(`the query failed: ${String(exit.cause)}`);
  return (exit.value.rows ?? []).map((row) => row.indexedKey);
}

export function answeredResult({ exit }: SearchAnswer): QueryResult {
  if (Exit.isFailure(exit)) throw new Error(`the query failed: ${String(exit.cause)}`);
  return exit.value;
}
