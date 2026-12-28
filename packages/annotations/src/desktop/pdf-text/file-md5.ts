import { Effect, Schema } from "effect";
import { createHash } from "node:crypto";
import type { FileHandle } from "node:fs/promises";
import { open, stat } from "node:fs/promises";

import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import { stampOf } from "@zotlit/zotero-reads/desktop/file-stamp.ts";

const HASH_BYTES = 2 ** 20;

class FileUnread extends Schema.TaggedError<
  FileUnread,
  { readonly brand: unique symbol }
>()("FileUnread", {
  cause: Schema.Defect(),
}) {}

const attempt = <A>(run: (signal: AbortSignal) => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) => FileUnread.make({ cause }),
  });

/** Reads from the start of a file that was just opened. */
export async function md5Of(
  file: FileHandle,
  signal: AbortSignal,
): Promise<string> {
  const hash = createHash("md5");
  const buffer = new Uint8Array(HASH_BYTES);
  for (;;) {
    signal.throwIfAborted();
    const { bytesRead } = await file.read(buffer, 0, HASH_BYTES);
    if (bytesRead === 0) return hash.digest("hex");
    hash.update(buffer.subarray(0, bytesRead));
  }
}

async function md5At(path: string, signal: AbortSignal): Promise<string> {
  const file = await open(path);
  try {
    return await md5Of(file, signal);
  } finally {
    await file.close();
  }
}

export interface PdfOnDisk {
  readonly attachmentKey: string;
  readonly absolutePath: string;
}

/**
 * The MD5 of a PDF as it is now, or null when the file cannot be read. It
 * reads the whole file only when the text store does not know the file with
 * its present size and time.
 */
export const fileMd5 = Effect.fn("fileMd5")(
  function* ({ attachmentKey, absolutePath }: PdfOnDisk) {
    const { reads } = yield* ZoteroReads;
    const stats = yield* attempt(() => stat(absolutePath));
    const stored = yield* reads
      .StoredPdfMd5({ attachmentKey, stamp: stampOf(stats) })
      .pipe(
        Effect.tapError((error) =>
          Effect.logDebug("The text store gave no MD5 of a PDF", error),
        ),
        Effect.orElseSucceed(() => null),
      );
    return stored ?? (yield* attempt((signal) => md5At(absolutePath, signal)));
  },
  (md5) =>
    md5.pipe(
      Effect.tapError((error) =>
        Effect.logDebug("The MD5 of a PDF could not be read", error),
      ),
      Effect.orElseSucceed(() => null),
    ),
);
