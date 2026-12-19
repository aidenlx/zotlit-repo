import type { ZoteroDatabase } from "#client/database.ts";
import type {
  DatabaseLayout,
  LayoutColumnRow,
  LayoutVersionRow,
} from "#layout/index.ts";
import type { QueryOperators } from "#queries/_shared.ts";
import type { AnyColumn, Query, SQL } from "drizzle-orm";
import { fillPlaceholders, sql } from "drizzle-orm";
import { Context, Effect, Schema } from "effect";

import type { ItemQueryLayoutError } from "./layout.ts";
import { layoutErrorOf } from "./layout.ts";

import {
  columnsByTable,
  hasVersionStamps,
  knownLayout,
  readLayoutStamps,
  recordLayout,
  selectLayoutColumns,
  selectLayoutVersions,
} from "#layout/index.ts";
import { defineQuery } from "#queries/_shared.ts";

export class ItemQueryDatabaseError extends Schema.TaggedError<
  ItemQueryDatabaseError,
  { readonly brand: unique symbol }
>()("ItemQueryDatabaseError", {
  query: Schema.String,
  params: Schema.Array(Schema.Unknown),
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `Failed query: ${this.query}\nparams: ${JSON.stringify(this.params, (_, value: unknown) => (typeof value === "bigint" ? String(value) : value))}`;
  }
}

export const sortOperation = <A>(read: () => A) =>
  Effect.try({
    try: read,
    catch: (cause) =>
      ItemQueryDatabaseError.make({
        query: "order Item Query matches",
        params: [],
        cause,
      }),
  });

export class ItemQueryDatabase extends Context.Service<
  ItemQueryDatabase,
  {
    /** The readers of this module query it; ZotLit Query passes it on and cannot read it, so `@zotlit/db` owns every statement. */
    readonly client: object;
    readonly budgetBytes?: number;
    readonly libraryRevision?: (libraryID: number) => object;
    readonly recentRows?: true;
  }
>()("@zotlit/db/ItemQueryDatabase") {}

export const itemQueryClient = Effect.gen(function* () {
  const { client } = yield* ItemQueryDatabase;
  return client as ZoteroDatabase;
});

const sortChanges = new WeakMap<object, number>();

export function recordSortChanges(client: object, rows: number) {
  sortChanges.set(client, (sortChanges.get(client) ?? 0) + rows);
}

const clientNumbers = new WeakMap<object, number>();
let clientsSeen = 0;

/**
 * The state of the database that a read sees. It changes with a new client,
 * with each library write on this connection (`total_changes()` minus temporary
 * sort rows), and with each commit of another connection (`data_version`).
 */
export const readDatabaseState: Effect.Effect<
  string,
  ItemQueryDatabaseError,
  ItemQueryDatabase
> = Effect.gen(function* () {
  const client = yield* itemQueryClient;
  let number = clientNumbers.get(client);
  if (number === undefined) {
    number = ++clientsSeen;
    clientNumbers.set(client, number);
  }
  const query =
    "select (select data_version from pragma_data_version) as version, total_changes() as changes";
  const state = yield* Effect.try({
    try: () => {
      const row = client.get<{ version: number; changes: number }>(
        sql.raw(query),
      );
      if (!row) throw new Error("SQLite returned no state of the database");
      return {
        version: row.version,
        changes: Number(row.changes) - (sortChanges.get(client) ?? 0),
      };
    },
    catch: (cause) => ItemQueryDatabaseError.make({ query, params: [], cause }),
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
  "layout",
  "libraries",
  "library-row-count",
  "scan-page",
  "candidate-set",
  "max-item-id",
  "text-sweep-window",
  "universe-rows",
  "field-vocabulary",
  "collection-paths",
  "tag-values",
  "tag-names",
  "tag-use",
  "max-creator-id",
  "creator-names",
  "creator-use",
  "hydrate-chunk",
  "activity-signals",
  "recent-top-rows",
  "recent-used-rows",
  "recent-row-count",
] as const;

export type ItemQueryReader = (typeof ITEM_QUERY_READERS)[number];

export interface StatementRun {
  readonly reader: ItemQueryReader;
  readonly params: Readonly<Record<string, unknown>>;
  readonly rows: readonly unknown[];
}

export const ItemQueryStatementObserver = Context.Reference<
  (run: StatementRun) => void
>("@zotlit/db/ItemQueryStatementObserver", { defaultValue: () => () => {} });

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

export interface Statement<TParams, TRow> {
  all(
    params: TParams,
  ): Effect.Effect<TRow[], ItemQueryReaderError, ItemQueryDatabase>;
}

interface UncheckedStatement<TParams, TRow> {
  all(
    params: TParams,
  ): Effect.Effect<TRow[], ItemQueryDatabaseError, ItemQueryDatabase>;
  readonly sql: (client: ZoteroDatabase) => string;
}

interface Builder<TRow> {
  toSQL(): Query;
  prepare(): { all(params?: Record<string, unknown>): TRow[] };
}

const readerStatements: {
  readonly reader: ItemQueryReader;
  readonly sql: (client: ZoteroDatabase) => string;
}[] = [];

/**
 * @internal The SQL text of every reader statement defined so far. The layout
 * manifest test compiles each one; load the reader modules first.
 */
export function readerStatementSQL(client: ZoteroDatabase): string[] {
  return readerStatements.map((statement) => statement.sql(client));
}

/**
 * @internal Every reader statement defined so far, with its SQL text. The plan
 * test reads it; load the reader modules first.
 */
export function readerStatementsOf(client: ZoteroDatabase): {
  readonly reader: ItemQueryReader;
  readonly sql: string;
}[] {
  return readerStatements.map((statement) => ({
    ...statement,
    sql: statement.sql(client),
  }));
}

export function unindexed(column: AnyColumn): SQL {
  return sql`+${column}`;
}

export type IdSlot = `id${number}`;

export function idSlots(size: number): {
  readonly names: readonly IdSlot[];
  readonly bind: (itemIDs: readonly number[]) => Record<IdSlot, number | null>;
} {
  const names = Array.from({ length: size }, (_, i) => `id${i}` as const);
  return {
    names,
    bind: (itemIDs) =>
      Object.fromEntries(names.map((slot, i) => [slot, itemIDs[i] ?? null])),
  };
}

type Build<TParams, TRow> = (
  db: ZoteroDatabase,
  operators: QueryOperators<TParams>,
) => Builder<TRow>;

export function defineStatement<TParams extends Record<string, unknown>>(
  reader: ItemQueryReader,
  { readsSearchRows = false }: { readonly readsSearchRows?: boolean } = {},
): <TRow>(build: Build<TParams, TRow>) => Statement<TParams, TRow> {
  return <TRow>(build: Build<TParams, TRow>) => {
    const statement = uncheckedStatement<TParams, TRow>(reader, build);
    if (!readsSearchRows) readerStatements.push({ reader, sql: statement.sql });
    return {
      all: (params) => Effect.andThen(checkLayout, statement.all(params)),
    };
  };
}

function uncheckedStatement<TParams extends Record<string, unknown>, TRow>(
  reader: ItemQueryReader,
  build: Build<TParams, TRow>,
): UncheckedStatement<TParams, TRow> {
  const query = defineQuery<TParams>()(build);
  const failure = (client: ZoteroDatabase, params: TParams, cause: unknown) => {
    const { sql, params: slots } = query(client).toSQL();
    return ItemQueryDatabaseError.make({
      query: sql,
      params: fillPlaceholders(slots, params),
      cause,
    });
  };
  return {
    sql: (client) => query(client).toSQL().sql,
    all: (params) =>
      Effect.gen(function* () {
        const client = yield* itemQueryClient;
        const observe = yield* ItemQueryStatementObserver;
        const after = yield* ItemQueryAfterStatement;
        return yield* Effect.suspend(() => {
          let rows: TRow[];
          try {
            rows = (
              query.prepared(client) as ReturnType<Builder<TRow>["prepare"]>
            ).all(params);
          } catch (cause) {
            return Effect.fail(failure(client, params, cause));
          }
          observe({ reader, params, rows });
          return after.pipe(
            Effect.mapError((cause) => failure(client, params, cause)),
            Effect.as(rows),
          );
        });
      }),
  };
}

const columnsStatement = uncheckedStatement<
  Record<string, never>,
  LayoutColumnRow
>("layout", selectLayoutColumns);

const versionsStatement = uncheckedStatement<
  Record<string, never>,
  LayoutVersionRow
>("layout", selectLayoutVersions);

export const readLayout: Effect.Effect<
  DatabaseLayout,
  ItemQueryDatabaseError,
  ItemQueryDatabase
> = Effect.gen(function* () {
  const client = yield* itemQueryClient;
  const known = knownLayout(client);
  if (known) return known;
  const all = yield* columnsStatement.all({});
  const columns = columnsByTable(all);
  const versionRows = hasVersionStamps(columns)
    ? yield* versionsStatement.all({})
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
