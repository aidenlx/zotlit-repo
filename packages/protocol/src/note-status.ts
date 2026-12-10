import { Schema } from "effect";

import { INDEXED_KEY_RE } from "@zotlit/zotero-types/keys";

const indexedKeyValue = Schema.String.check(Schema.isPattern(INDEXED_KEY_RE));

export const noteStatusResponseSchema = Schema.Struct({
  keys: Schema.Array(indexedKeyValue),
});

export type NoteStatusResponse = typeof noteStatusResponseSchema.Type;
