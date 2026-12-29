import type { Scope } from "effect";
import { Context, Effect, Layer, Schema } from "effect";

import { logText } from "@zotlit/shared/log-text";

import { ADDON_ID } from "#constant.ts";

export type ItemTreeColumn = Omit<
  _ZoteroTypes.ItemTreeManager.ItemTreeColumnOptions,
  "pluginID"
>;

export class ColumnRefused extends Schema.TaggedError<
  ColumnRefused,
  { readonly brand: unique symbol }
>()("ColumnRefused", { dataKey: Schema.String }) {
  override get message(): string {
    return `ItemTreeManager.registerColumn failed for ${this.dataKey} column`;
  }
}

export class ItemTree extends Context.Service<
  ItemTree,
  {
    readonly column: (
      column: ItemTreeColumn,
    ) => Effect.Effect<void, ColumnRefused, Scope.Scope>;
    /** Zotero reads each cell again. Zotero 9 opens a database transaction for it. */
    readonly refreshColumns: Effect.Effect<void>;
  }
>()("zotlit/zotero/ItemTree") {}

export const layerItemTree = Layer.succeed(ItemTree, {
  column: Effect.fnUntraced(function* (column: ItemTreeColumn) {
    yield* Effect.acquireRelease(
      Effect.gen(function* () {
        const id = Zotero.ItemTreeManager.registerColumn({
          ...column,
          pluginID: ADDON_ID,
        });
        if (id !== false) return id;
        yield* Effect.logError(
          "ItemTreeManager.registerColumn returned false",
        ).pipe(
          Effect.annotateLogs({
            dataKey: logText("schemaWord", column.dataKey),
            pluginID: ADDON_ID,
          }),
        );
        return yield* ColumnRefused.make({ dataKey: column.dataKey });
      }),
      (id) => Effect.sync(() => Zotero.ItemTreeManager.unregisterColumn(id)),
    );
  }),
  refreshColumns: Effect.sync(() => Zotero.ItemTreeManager.refreshColumns()),
});
