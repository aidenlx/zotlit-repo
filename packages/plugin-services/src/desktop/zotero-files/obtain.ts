import type { ZoteroFileProblem } from "#core/zotero-files/refusal.ts";
import type { ZoteroFileRecord } from "#obsidian/zotero-files/file-record.ts";
import { Effect, FileSystem, Stream } from "effect";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";

import type { DeviceStorage } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";

import { ZoteroFileDownload } from "./download.ts";

import {
  fileProblem,
  isOldVersion,
} from "#obsidian/zotero-files/file-record.ts";
import {
  keepOutdatedFileMd5,
  outdatedFileMd5,
} from "#obsidian/zotero-files/outdated-files.ts";

export interface WantedZoteroFile {
  readonly record: ZoteroFileRecord;
  readonly path: string | null;
  readonly mayDownload: boolean;
}

export interface ObtainedZoteroFile {
  readonly path: string | null;
  readonly problem: ZoteroFileProblem | undefined;
  /**
   * The synced version that a picture of the file must show. `undefined` when
   * the version is not known.
   */
  readonly syncedMd5: string | null | undefined;
}

const md5Of = Effect.fnUntraced(function* (path: string) {
  const fs = yield* FileSystem.FileSystem;
  const hash = yield* fs.stream(path).pipe(
    Stream.runFold(
      () => createHash("md5"),
      (sum, bytes) => sum.update(bytes),
    ),
  );
  return hash.digest("hex");
});

const inspect = Effect.fnUntraced(
  function* (path: string, bytesDecide: boolean) {
    if (bytesDecide) return { md5: yield* md5Of(path) };
    const fs = yield* FileSystem.FileSystem;
    return (yield* fs.exists(path)) ? { md5: null } : null;
  },
  Effect.orElseSucceed(() => null),
);

const lookAt = Effect.fnUntraced(function* (
  key: string,
  { record, path }: Pick<WantedZoteroFile, "record" | "path">,
  preview: boolean,
): Effect.fn.Return<
  ObtainedZoteroFile,
  never,
  DeviceStorage | FileSystem.FileSystem
> {
  const { serverMd5, syncedMd5, downloadPending } = record;
  const outdatedMd5 = yield* outdatedFileMd5(key);
  const bytesDecide =
    outdatedMd5 !== undefined ||
    (serverMd5 !== null && (downloadPending || serverMd5 !== syncedMd5));
  const file = path === null ? null : yield* inspect(path, bytesDecide);
  const problem = fileProblem(record, file, outdatedMd5);
  const md5 = file?.md5 ?? null;
  const stillOutdatedMd5 = outdatedMd5 === serverMd5 ? undefined : outdatedMd5;
  const nextOutdatedMd5 =
    md5 === null || md5 === stillOutdatedMd5
      ? stillOutdatedMd5
      : isOldVersion(record, md5)
        ? md5
        : undefined;
  if (!preview && nextOutdatedMd5 !== outdatedMd5)
    yield* keepOutdatedFileMd5(key, nextOutdatedMd5);
  const versionUnknown =
    problem &&
    serverMd5 === null &&
    (downloadPending || file !== null || syncedMd5 === outdatedMd5);
  const changedHere = md5 !== null && !problem && md5 !== serverMd5;
  return {
    path,
    problem,
    syncedMd5: versionUnknown
      ? undefined
      : changedHere
        ? syncedMd5
        : (serverMd5 ?? syncedMd5),
  };
});

/**
 * Looks at the files on this computer, has Zotero download those that a note
 * cannot use and that Zotero marked, and then looks at them again. A preview
 * only looks, and keeps nothing.
 */
export const obtainZoteroFiles = Effect.fnUntraced(function* (
  files: ReadonlyMap<string, WantedZoteroFile>,
  { preview = false }: { preview?: boolean | undefined } = {},
) {
  const obtained = new Map<string, ObtainedZoteroFile>();
  const look = (key: string, file: Pick<WantedZoteroFile, "record" | "path">) =>
    Effect.map(lookAt(key, file, preview), (found) => obtained.set(key, found));
  for (const [key, file] of files) yield* look(key, file);
  if (preview) return obtained;
  const toDownload = Array.from(files)
    .filter(
      ([key, { mayDownload, record }]) =>
        mayDownload &&
        record.downloadPending &&
        obtained.get(key)!.problem !== undefined,
    )
    .map(([key]) => key);
  if (toDownload.length === 0) return obtained;
  const records = yield* (yield* ZoteroFileDownload).download(toDownload, [
    ...files.keys(),
  ]);
  // Zotero can replace or restore each of the files during the wait.
  for (const [key, { path }] of files) {
    const record = records.get(key);
    if (!record) continue;
    const { fileName } = record;
    // Zotero shortens a name that the file system does not take.
    const pathNow =
      path !== null && fileName !== null ? join(dirname(path), fileName) : path;
    yield* look(key, { record, path: pathNow });
  }
  return obtained;
});
