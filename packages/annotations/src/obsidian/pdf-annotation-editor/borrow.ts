import type {
  BorrowedExcerptDocument,
  ExcerptCropPage,
} from "#obsidian/excerpt-image/reader-borrow.ts";
import { Effect } from "effect";

import { attachmentPathKey } from "@zotlit/db/path";
import {
  logServices,
  withLogCategory,
} from "@zotlit/plugin-kernel/effect-log.ts";
import type { ReaderDocument } from "@zotlit/reader-api";
import type { OperatingSystem } from "@zotlit/shared/platform";

/** The open reader of a file. The system says if letter case tells two paths apart. */
export function readerAt<R extends { readonly absolutePath: string | null }>(
  readers: readonly R[],
  absolutePath: string,
  os: OperatingSystem,
): R | undefined {
  const key = attachmentPathKey(absolutePath, os);
  return readers.find(
    (reader) =>
      reader.absolutePath !== null &&
      attachmentPathKey(reader.absolutePath, os) === key,
  );
}

export function borrowReaderDocument(
  document_: ReaderDocument | null,
  path: string | null,
): BorrowedExcerptDocument | null {
  if (!document_ || !path || !document_.current()) return null;
  const answered = <A>(read: Promise<A | null>, what: string) =>
    read.catch((error: unknown) => {
      Effect.runSyncWith(logServices)(
        Effect.logDebug("The reader's document did not answer a borrow").pipe(
          Effect.annotateLogs({
            what,
            error,
          }),
          withLogCategory("pdf-annotation-editor"),
        ),
      );
      return null;
    });
  return {
    path,
    document: document_.proxy,
    current: () => document_.current(),
    bytes: () => answered(document_.bytes(), "bytes"),
    createCanvas: () => document_.ownerDocument.createElement("canvas"),
    page: (pageIndex) =>
      answered(
        document_.page(pageIndex) as Promise<ExcerptCropPage | null>,
        "page",
      ),
  };
}
