import type {
  AnnotationOccurrence,
  NoteCitationOccurrence,
  NoteScanRecord,
} from "#worker/citation-index/scan-note.ts";
import { Schema } from "effect";

import { IndexedKeys } from "#worker/citation-parse/rpc.ts";

function arrayOf<T>() {
  return Schema.declare((u: unknown): u is T[] => Array.isArray(u));
}

const CitekeyRecordSchema = Schema.Struct({
  path: Schema.String,
  mtime: Schema.Finite,
  size: Schema.Finite,
  scannerRevision: Schema.Int,
  citekeys: arrayOf<NoteCitationOccurrence>(),
  wikilinks: arrayOf<NoteCitationOccurrence>(),
  malformedWikilinks: arrayOf<NoteScanRecord["malformedWikilinks"][number]>(),
  annotations: arrayOf<AnnotationOccurrence>(),
  malformedAnnotationCitations:
    arrayOf<NoteScanRecord["malformedAnnotationCitations"][number]>(),
});

const RestoredPathSchema = Schema.Struct({
  ...IndexedKeys.fields,
  path: Schema.String,
  mtime: Schema.Finite,
  size: Schema.Finite,
  scannerRevision: Schema.Int,
  empty: Schema.Boolean,
});

export const RecordsReply = Schema.fromJsonString(
  Schema.mutable(
    Schema.Array(
      Schema.Struct({ ...CitekeyRecordSchema.fields, anchors: Schema.String }),
    ),
  ),
);
export const RestoreReply = Schema.fromJsonString(
  Schema.mutable(Schema.Array(RestoredPathSchema)),
);
