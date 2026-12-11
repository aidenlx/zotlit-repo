import type {
  FileSyncSource,
  FileSyncSourceId,
  LibraryKind,
  SourceResolution,
} from "#core/attachment-file/file-sync.ts";
import { Context, Effect, Layer } from "effect";

import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import type { DeviceStorageError } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import { DeviceStorage } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import {
  FILE_SYNC_SOURCE_KEY,
  FILE_SYNC_SOURCES,
  fileSyncChoiceOf,
  resolveFileSource,
} from "#core/attachment-file/file-sync.ts";

export interface FileSyncShape {
  /** The sources that this build offers, in the order of the setting. */
  readonly offered: readonly FileSyncSource[];
  /** The stored choice of My Library; `null` when none is stored. */
  readonly choice: Effect.Effect<FileSyncSourceId | null>;
  /** The source of My Library while no choice is stored. */
  readonly byDefault: Effect.Effect<FileSyncSourceId>;
  choose(source: FileSyncSourceId): Effect.Effect<void, DeviceStorageError>;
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

/** The name of each source, as the setting lists it. */
export const SOURCE_NAMES: Record<FileSyncSourceId, () => string> = {
  "zotero-storage": () => m.settings_file_sync_zotero_storage(),
  "zotlit-cloud": () => m.settings_file_sync_zotlit_cloud(),
  webdav: () => m.settings_file_sync_webdav(),
};

/**
 * The file sync source over `sources`, the sources that this build builds,
 * and `byDefault`, the source of My Library with no stored choice.
 */
export const layerFileSync = <R, RDefault>(
  sources: Effect.Effect<readonly FileSyncSource[], never, R>,
  byDefault: Effect.Effect<FileSyncSourceId, never, RDefault>,
) =>
  Layer.effect(
    FileSync,
    Effect.gen(function* () {
      const device = yield* DeviceStorage;
      const notifier = yield* Notifier;
      const defaultContext = yield* Effect.context<RDefault>();
      const defaultNow = Effect.provideContext(byDefault, defaultContext);
      const offered = (yield* sources)
        .slice()
        .sort(
          (a, b) =>
            FILE_SYNC_SOURCES.indexOf(a.id) - FILE_SYNC_SOURCES.indexOf(b.id),
        );
      let toldFallback = false;

      const choice = device.load(FILE_SYNC_SOURCE_KEY).pipe(
        Effect.map((raw) => fileSyncChoiceOf(raw)),
        Effect.catch((error) =>
          Effect.as(
            Effect.logWarning("The file sync source was not read").pipe(
              Effect.annotateLogs({ error }),
              withLogCategory("file-sync"),
            ),
            null,
          ),
        ),
      );

      const tellFallback = (chosen: FileSyncSourceId, read: FileSyncSourceId) =>
        Effect.suspend(() => {
          if (toldFallback) return Effect.void;
          toldFallback = true;
          return notifier.show(
            m.notice_file_sync_fallback({
              chosen: SOURCE_NAMES[chosen](),
              source: SOURCE_NAMES[read](),
            }),
          );
        });

      return FileSync.of({
        offered,
        choice: choice.pipe(Effect.withSpan("FileSync.choice")),
        byDefault: defaultNow.pipe(Effect.withSpan("FileSync.byDefault")),
        choose: Effect.fn("FileSync.choose")((source: FileSyncSourceId) =>
          device.save(FILE_SYNC_SOURCE_KEY, source),
        ),
        resolve: Effect.fn("FileSync.resolve")(function* (
          library: LibraryKind,
        ) {
          const stored = yield* choice;
          const byDefault = yield* defaultNow;
          const resolution = resolveFileSource(
            library,
            { stored, byDefault },
            offered,
          );
          if (resolution.kind === "source" && resolution.fellBackFrom !== null)
            yield* tellFallback(resolution.fellBackFrom, resolution.source.id);
          return resolution;
        }),
      });
    }),
  );
