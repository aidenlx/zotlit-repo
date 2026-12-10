import type { ZoteroDatabase } from "#client/database.ts";
import type { DatabaseLayout, LayoutVersions } from "#layout/index.ts";
import { Schema } from "effect";

import {
  describeLayoutGaps,
  NotZoteroDatabaseError,
  readDatabaseLayout,
  readLayoutStamps,
} from "#layout/index.ts";

export type { LayoutGap, LayoutVersions } from "#layout/index.ts";

export class ItemQueryLayoutError extends Schema.TaggedError<
  ItemQueryLayoutError,
  { readonly brand: unique symbol }
>()("ItemQueryLayoutError", {
  missing: Schema.Array(
    Schema.Struct({
      table: Schema.String,
      column: Schema.NullOr(Schema.String),
    }),
  ),
  versions: Schema.Struct({
    userdata: Schema.NullOr(Schema.Finite),
    compatibility: Schema.NullOr(Schema.Finite),
  }),
}) {
  override get message(): string {
    return `This version of ZotLit cannot read the data layout of this Zotero database. Missing: ${describeLayoutGaps(this.missing)}. Update ZotLit to read it.`;
  }
}

export function layoutErrorOf(
  layout: DatabaseLayout,
  versions: LayoutVersions,
): ItemQueryLayoutError | null {
  return layout.missing.length === 0
    ? null
    : ItemQueryLayoutError.make({ missing: layout.missing, versions });
}

export function checkDatabaseLayout(client: ZoteroDatabase): DatabaseLayout {
  const layout = readDatabaseLayout(client);
  if (!layout.isZoteroDatabase) throw new NotZoteroDatabaseError();
  const error = layoutErrorOf(layout, readLayoutStamps(client));
  if (error) throw error;
  return layout;
}
