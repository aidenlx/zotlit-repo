import { Effect, Schema } from "effect";
import { stat } from "node:fs/promises";

import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import { stampOf } from "@zotlit/zotero-reads/desktop/file-stamp.ts";

class StatFailed extends Schema.TaggedError<
  StatFailed,
  { readonly brand: unique symbol }
>()("StatFailed", {
  cause: Schema.Defect(),
}) {}

/** Null when the text store has no text of the file as it is now, or when the file or the store cannot be read. */
export const storedMd5 = Effect.fn("storedMd5")(
  function* ({
    attachmentKey,
    absolutePath,
  }: {
    readonly attachmentKey: string;
    readonly absolutePath: string;
  }) {
    const { reads } = yield* ZoteroReads;
    const stats = yield* Effect.tryPromise({
      try: () => stat(absolutePath),
      catch: (cause) => StatFailed.make({ cause }),
    });
    return yield* reads.StoredPdfMd5({ attachmentKey, stamp: stampOf(stats) });
  },
  (md5) =>
    md5.pipe(
      Effect.tapError((error) =>
        Effect.logDebug("The MD5 of a PDF could not be found", error),
      ),
      Effect.orElseSucceed(() => null),
    ),
);
