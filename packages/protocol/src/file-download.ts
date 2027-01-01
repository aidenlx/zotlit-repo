import { Schema } from "effect";

import { INDEXED_KEY_RE } from "@zotlit/zotero-types/keys";

/**
 * The Companion serves this path on the HTTP server of Zotero. The plugin
 * starts the downloads that Zotero allows, and asks again until no file comes.
 * Then it reads the library and the files again: no answer tells whether a file
 * came.
 */
export const FILE_DOWNLOAD_PATH = "/zotlit/files/download";

export const FILE_DOWNLOAD_ANSWER_WITHIN_MS = 1000;

const indexedKey = Schema.String.check(Schema.isPattern(INDEXED_KEY_RE));

export const fileDownloadRequestSchema = Schema.Struct({
  files: Schema.Array(indexedKey),
  /** `false` starts no download, and asks about those that come now. */
  start: Schema.Boolean,
});

/** The files that come now. Zotero is done with each other file of the request. */
export const fileDownloadResponseSchema = Schema.Struct({
  downloading: Schema.Array(
    Schema.Struct({ key: indexedKey, percent: Schema.Finite }),
  ),
});

export type FileDownloadRequest = typeof fileDownloadRequestSchema.Type;
export type FileDownloadResponse = typeof fileDownloadResponseSchema.Type;
