import type { ZoteroDatabase } from "#client/database.ts";
import type { DatabaseLayout } from "#layout/index.ts";
import { Context, Effect, Predicate, Redacted, Schema } from "effect";

import type { Sql } from "@zotlit/sqlite";
import { QueryError } from "@zotlit/sqlite";

import type { ItemQueryLayoutError } from "./layout.ts";
import { layoutErrorOf } from "./layout.ts";

import { DATABASE_STATE } from "#client/database-state.ts";
import {
  columnsByTable,
  hasVersionStamps,
  knownLayout,
  layoutColumns,
  layoutVersions,
  readLayoutStamps,
  recordLayout,
} from "#layout/index.ts";

export class ItemQueryDatabaseError extends Schema.TaggedError<
  ItemQueryDatabaseError,
  { readonly brand: unique symbol }
>()("ItemQueryDatabaseError", {
  query: Schema.String,
  reader: Schema.String,
  causeTag: Schema.NullOr(Schema.String),
  /** Its message can quote a row or a bound value. */
  cause: Schema.Redacted(Schema.Defect()),
}) {
  override get message(): string {
    return `Failed query: ${this.query}`;
  }
}

const databaseError = (
  { reader, query }: { readonly reader: string; readonly query: string },
  thrown: unknown,
) => {
  const cause = thrown instanceof QueryError ? thrown.cause : thrown;
  return ItemQueryDatabaseError.make({
    query,
    reader,
    causeTag:
      Predicate.hasProperty(cause, "_tag") && typeof cause._tag === "string"
        ? cause._tag
        : null,
    cause: Redacted.make(cause),
  });
};

export const sortOperation = Effect.fnUntraced(function* <A>(read: () => A) {
  const after = yield* ItemQueryAfterStatement;
  const failure = (cause: unknown) =>
    databaseError({ reader: "sort", query: "order Item Query matches" }, cause);
  const result = yield* Effect.try({ try: read, catch: failure });
  yield* Effect.mapError(after, failure);
  return result;
});

export class ItemQueryDatabase extends Context.Service<
  ItemQueryDatabase,
  {
    /** The readers of this module query it; ZotLit Query passes it on and cannot read it, so `@zotlit/db` owns every statement. */
    readonly client: object;
    readonly budgetBytes?: number;
    readonly libraryRevision?: (libraryID: number) => object;
    readonly recentRows?: true;
    /** The state of the rows that a read sees, from a source that knows it better than SQLite: the same text means the same rows. With `searchIndex`, it also changes with each change of the search index. */
    readonly state?: (searchIndex: boolean) => string;
  }
>()("@zotlit/db/ItemQueryDatabase") {}

export const itemQueryClient = Effect.gen(function* () {
  const { client } = yield* ItemQueryDatabase;
  return client as ZoteroDatabase;
});

const clientNumbers = new WeakMap<object, number>();
let clientsSeen = 0;

/**
 * The state of the database that a read sees, so two reads that answer the
 * same state read the same rows. A source with its own `state` gives it, and
 * `searchIndex` says that the read also reads the search index. Otherwise it
 * changes with a new client, with each write of this connection
 * (`total_changes()`), and with each commit of another connection
 * (`data_version`).
 */
export const readDatabaseState = (
  searchIndex: boolean,
): Effect.Effect<string, ItemQueryDatabaseError, ItemQueryDatabase> =>
  Effect.gen(function* () {
    const { state: sourceState } = yield* ItemQueryDatabase;
    if (sourceState) return sourceState(searchIndex);
    const client = yield* itemQueryClient;
    let number = clientNumbers.get(client);
    if (number === undefined) {
      number = ++clientsSeen;
      clientNumbers.set(client, number);
    }
    const state = yield* Effect.try({
      try: () => {
        const row = client.get(DATABASE_STATE);
        if (!row) throw new Error("SQLite returned no state of the database");
        return row;
      },
      catch: (cause) =>
        databaseError(
          { reader: "database-state", query: DATABASE_STATE.text },
          cause,
        ),
    });
    return `${number}:${state.version}:${state.changes}`;
  });

export type ItemQueryReaderError =
  | ItemQueryLayoutError
  | ItemQueryDatabaseError;

export const ITEM_QUERY_READERS = [
  "parent-leaf-candidate-set",
  "parent-child-candidate-set",
  "relation-candidate-set",
  "item-attachments",
  "item-annotations",
  "attachment-annotations",
  "item-notes",
  "nonempty-relation",
  "attachment-row-count",
  "attachment-candidate-set",
  "attachment-scan-page",
  "attachment-universe-rows",
  "attachment-details",
  "attachment-tags",
  "annotation-row-count",
  "annotation-candidate-set",
  "annotation-scan-page",
  "annotation-universe-rows",
  "annotation-details",
  "annotation-tags",
  "annotation-copies",
  "layout",
  "libraries",
  "library-row-count",
  "scan-page",
  "candidate-set",
  "max-item-id",
  "creator-sweep-window",
  "text-sweep-window",
  "universe-rows",
  "field-vocabulary",
  "collection-paths",
  "tag-values",
  "tag-names",
  "tag-use",
  "citation-key-window",
  "named-papers",
  "tagged-paper-candidate-set",
  "max-creator-id",
  "creator-names",
  "creator-use",
  "paper-creators",
  "hydrate-chunk",
  "activity-signals",
  "top-papers-by-activity",
  "top-papers-by-date",
] as const;

export type ItemQueryReader = (typeof ITEM_QUERY_READERS)[number];

export interface StatementRun {
  readonly reader: ItemQueryReader;
  readonly statement: Sql;
  readonly rows: readonly unknown[];
}

export const ItemQueryStatementObserver = Context.Reference<
  (run: StatementRun) => void
>("@zotlit/db/ItemQueryStatementObserver", { defaultValue: () => () => {} });

/** The read of a statement is synchronous, so what the storage counts during it belongs to this query alone. */
export const ItemQueryStatementMeter = Context.Reference<
  <Row>(read: () => Row[]) => Row[]
>("@zotlit/db/ItemQueryStatementMeter", {
  defaultValue: () => (read) => read(),
});

export class ItemQueryStopped extends Schema.TaggedError<
  ItemQueryStopped,
  { readonly brand: unique symbol }
>()("ItemQueryStopped", {}) {
  override get message() {
    return "The query passed the limit of its host";
  }
}

export const ItemQueryAfterStatement = Context.Reference<
  Effect.Effect<void, ItemQueryStopped>
>("@zotlit/db/ItemQueryAfterStatement", { defaultValue: () => Effect.void });

const asRead = <Row>(row: Row): Row => row;

function runStatement<Row, Result>(
  reader: ItemQueryReader,
  statement: Sql<Row>,
  toRow: (row: Row) => Result,
): Effect.Effect<Result[], ItemQueryDatabaseError, ItemQueryDatabase> {
  const failure = (cause: unknown) =>
    databaseError({ reader, query: statement.text }, cause);
  return Effect.gen(function* () {
    const client = yield* itemQueryClient;
    const observe = yield* ItemQueryStatementObserver;
    const meter = yield* ItemQueryStatementMeter;
    const after = yield* ItemQueryAfterStatement;
    const rows = yield* Effect.try({
      try: () => meter(() => client.all(statement)).map((row) => toRow(row)),
      catch: failure,
    });
    observe({ reader, statement, rows });
    yield* Effect.mapError(after, failure);
    return rows;
  });
}

export function readRows<Row>(
  reader: ItemQueryReader,
  statement: Sql<Row>,
): Effect.Effect<Row[], ItemQueryReaderError, ItemQueryDatabase>;
export function readRows<Row, Result>(
  reader: ItemQueryReader,
  statement: Sql<Row>,
  toRow: (row: Row) => Result,
): Effect.Effect<Result[], ItemQueryReaderError, ItemQueryDatabase>;
export function readRows<Row>(
  reader: ItemQueryReader,
  statement: Sql<Row>,
  toRow: (row: Row) => unknown = asRead,
): Effect.Effect<unknown[], ItemQueryReaderError, ItemQueryDatabase> {
  return Effect.andThen(checkLayout, runStatement(reader, statement, toRow));
}

export const readItemIDs = (
  reader: ItemQueryReader,
  statement: Sql<{ itemID: number }>,
) =>
  Effect.map(readRows(reader, statement), (rows) =>
    rows.map((row) => row.itemID),
  );

export const readLayout: Effect.Effect<
  DatabaseLayout,
  ItemQueryDatabaseError,
  ItemQueryDatabase
> = Effect.gen(function* () {
  const client = yield* itemQueryClient;
  const known = knownLayout(client);
  if (known) return known;
  const all = yield* runStatement("layout", layoutColumns, asRead);
  const columns = columnsByTable(all);
  const versionRows = hasVersionStamps(columns)
    ? yield* runStatement("layout", layoutVersions, asRead)
    : [];
  return recordLayout(client, columns, versionRows);
});

export const checkLayout: Effect.Effect<
  DatabaseLayout,
  ItemQueryLayoutError | ItemQueryDatabaseError,
  ItemQueryDatabase
> = Effect.gen(function* () {
  const layout = yield* readLayout;
  const client = yield* itemQueryClient;
  const error = layoutErrorOf(layout, readLayoutStamps(client));
  if (error) return yield* error;
  return layout;
});
