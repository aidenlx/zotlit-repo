import type {
  FileSyncSource,
  FileSyncSourceId,
  LibraryKind,
  SourceResolution,
} from "#core/attachment-file/file-sync.ts";
import type { Effect } from "effect";
import { Context } from "effect";

export interface FileSyncShape {
  /** The sources that this build offers, in the order of the setting. */
  readonly offered: readonly FileSyncSource[];
  /** The stored choice of My Library; `null` when none is stored. */
  readonly choice: Effect.Effect<FileSyncSourceId | null>;
  choose(source: FileSyncSourceId): Effect.Effect<void>;
  /**
   * The source that reads the attachments of a library. A stored choice that
   * this build cannot offer stays stored, and the first resolution that falls
   * back from it tells the user.
   */
  resolve(
    library: LibraryKind,
  ): Effect.Effect<SourceResolution<FileSyncSource>>;
}

/** The file sync source of My Library and the sources this build offers. */
export class FileSync extends Context.Service<FileSync, FileSyncShape>()(
  "zotlit/attachment-file/FileSync",
) {}
