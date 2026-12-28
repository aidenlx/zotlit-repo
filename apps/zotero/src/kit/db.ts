import { Context, Effect, Layer, Schema } from "effect";

export class ZoteroDbError extends Schema.TaggedError<
  ZoteroDbError,
  { readonly brand: unique symbol }
>()("ZoteroDbError", { sql: Schema.String, cause: Schema.Defect() }) {}

export type Row = Readonly<Record<string, unknown>>;

export class ZoteroDB extends Context.Service<
  ZoteroDB,
  {
    readonly query: (
      sql: string,
    ) => Effect.Effect<readonly Row[], ZoteroDbError>;
  }
>()("zotlit/zotero/ZoteroDB") {}

export const layerZoteroDB = Layer.succeed(ZoteroDB, {
  query: Effect.fnUntraced(function* (sql: string) {
    return yield* Effect.tryPromise({
      try: async () => (await Zotero.DB.queryAsync(sql)) ?? [],
      catch: (cause) => ZoteroDbError.make({ sql, cause }),
    });
  }),
});
