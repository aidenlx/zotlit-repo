import { Schema } from "effect";

import { isIndexedKey } from "@zotlit/zotero-types/keys";

const indexedKeyValue = Schema.String.check(Schema.makeFilter(isIndexedKey));

export const noteStatusResponseSchema = Schema.Struct({
  keys: Schema.Array(indexedKeyValue),
});

export type NoteStatusResponse = typeof noteStatusResponseSchema.Type;
