import { Schema } from "effect";

import type { QueryItem } from "./fields.ts";

export const queryItemSeedSchema = Schema.Struct({
  scan: Schema.Struct({
    itemID: Schema.Finite,
    key: Schema.String,
    itemType: Schema.String,
    dateAdded: Schema.NullOr(Schema.Finite),
    dateModified: Schema.NullOr(Schema.Finite),
  }),
  groupID: Schema.NullOr(Schema.Finite),
  fields: Schema.Record(Schema.String, Schema.String),
  custom: Schema.Record(Schema.String, Schema.String),
  customFieldNames: Schema.Array(Schema.String),
  creators: Schema.Array(
    Schema.Struct({
      firstName: Schema.String,
      lastName: Schema.String,
      fieldMode: Schema.Literals([0, 1]),
      creatorType: Schema.String,
      primary: Schema.Boolean,
    }),
  ),
  tags: Schema.Array(
    Schema.Struct({ name: Schema.String, type: Schema.Literals([0, 1]) }),
  ),
  collections: Schema.Array(Schema.Array(Schema.String)),
});

export type QueryItemSeed = typeof queryItemSeedSchema.Type;

export function queryItemFrom(seed: QueryItemSeed): QueryItem {
  return {
    scan: seed.scan,
    groupID: seed.groupID,
    hydrated: {
      fields: new Map(Object.entries(seed.fields)),
      custom: new Map(Object.entries(seed.custom)),
      creators: seed.creators,
      tags: seed.tags,
      collections: seed.collections,
    },
    customFieldNames: seed.customFieldNames,
    attachments: [],
    annotations: [],
    notes: [],
  };
}
