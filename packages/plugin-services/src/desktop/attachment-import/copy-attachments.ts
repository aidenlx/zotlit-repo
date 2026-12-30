import type { PlatformError } from "effect";
import { Effect, FileSystem, Option, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, lstat } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { CloneMethod } from "@zotlit/obsidian-desktop/clone-file.ts";
import {
  cloneFile,
  refusalFacts,
} from "@zotlit/obsidian-desktop/clone-file.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { nodeFileSystemCall } from "@zotlit/plugin-kernel/errno.ts";

const logged = withLogCategory("attachment-import");

const CHUNK_SIZE = 64 * 1024;

export type AttachmentCopySource =
  | { kind: "path"; path: string }
  | { kind: "handle"; handle: FileSystem.File };

export interface AttachmentCopyItem {
  source: AttachmentCopySource;
  dest: string;
}

export interface AttachmentCopyResult {
  copied: number;
  skipped: number;
  missing: number;
}

export class DestinationSymlinkError extends Schema.TaggedError<
  DestinationSymlinkError,
  { readonly brand: unique symbol }
>()("DestinationSymlinkError", { dest: Schema.String }) {
  override get message(): string {
    return `Refusing to write through existing symbolic link at destination: ${this.dest}`;
  }
}

export type AttachmentCopyFailure =
  | PlatformError.PlatformError
  | DestinationSymlinkError;

export const copyAttachments = Effect.fnUntraced(function* (
  items: readonly AttachmentCopyItem[],
  clone: CloneMethod,
): Effect.fn.Return<
  AttachmentCopyResult,
  AttachmentCopyFailure,
  FileSystem.FileSystem
> {
  const result: AttachmentCopyResult = { copied: 0, skipped: 0, missing: 0 };
  for (const item of items) {
    result[yield* copyAttachment(item, clone)] += 1;
  }
  return result;
});

const copyAttachment = (
  { source, dest }: AttachmentCopyItem,
  clone: CloneMethod,
): Effect.Effect<
  keyof AttachmentCopyResult,
  AttachmentCopyFailure,
  FileSystem.FileSystem
> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const sourceInfo =
      source.kind === "handle"
        ? yield* source.handle.stat
        : yield* fs.stat(source.path);
    if (yield* destMatches(sourceInfo, dest)) return "skipped" as const;
    yield* writeCopy(dest, { source, sourceInfo, clone });
    return "copied" as const;
  }).pipe(
    Effect.catchReason("PlatformError", "NotFound", (_reason, error) =>
      Effect.logWarning("Skipped attachment with missing source").pipe(
        Effect.annotateLogs({ dest, error }),
        logged,
        Effect.as("missing" as const),
      ),
    ),
  );

const writeCopy = (
  dest: string,
  {
    source,
    sourceInfo,
    clone,
  }: {
    readonly source: AttachmentCopySource;
    readonly sourceInfo: FileSystem.File.Info;
    readonly clone: CloneMethod;
  },
): Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const tempPath = join(dirname(dest), `.${randomUUID()}.zotlit-tmp`);
    yield* Effect.gen(function* () {
      yield* copyIntoTemp(source, tempPath, clone);
      const times = Option.all([sourceInfo.atime, sourceInfo.mtime]);
      if (Option.isSome(times)) {
        const [atime, mtime] = times.value;
        yield* fs.utimes(tempPath, atime, mtime);
      }
      yield* fs.rename(tempPath, dest);
    }).pipe(Effect.tapCause(() => fs.remove(tempPath, { force: true })));
  }).pipe(Effect.uninterruptible);

const copyIntoTemp = (
  source: AttachmentCopySource,
  tempPath: string,
  clone: CloneMethod,
): Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem> => {
  if (source.kind === "handle") {
    return Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const target = yield* fs.open(tempPath, { flag: "wx" });
        let position = 0n;
        while (true) {
          const chunk = yield* source.handle.readAlloc(CHUNK_SIZE, {
            position,
          });
          if (Option.isNone(chunk)) return;
          yield* target.writeAll(chunk.value);
          position += BigInt(chunk.value.byteLength);
        }
      }),
    );
  }
  return cloneFile(source.path, tempPath, clone).pipe(
    Effect.catchTag("CloneUnsupported", ({ refusal }) =>
      Effect.logDebug("Copied an attachment that could not be cloned").pipe(
        Effect.annotateLogs(refusalFacts(refusal)),
        logged,
        Effect.andThen(
          nodeFileSystemCall("copyFile", source.path, () =>
            copyFile(source.path, tempPath, constants.COPYFILE_EXCL),
          ),
        ),
      ),
    ),
  );
};

const destMatches = (
  sourceInfo: FileSystem.File.Info,
  dest: string,
): Effect.Effect<boolean, AttachmentCopyFailure> =>
  nodeFileSystemCall("lstat", dest, () => lstat(dest, { bigint: true })).pipe(
    Effect.flatMap((destStat) =>
      destStat.isSymbolicLink()
        ? Effect.fail(DestinationSymlinkError.make({ dest }))
        : Effect.succeed(
            sourceInfo.size === destStat.size &&
              Option.exists(
                sourceInfo.mtime,
                (mtime) => mtime.getTime() === destStat.mtime.getTime(),
              ),
          ),
    ),
    Effect.catchReason("PlatformError", "NotFound", () =>
      Effect.succeed(false),
    ),
  );
