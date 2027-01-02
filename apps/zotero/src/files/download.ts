import type { ServerRequest } from "#kit/server.ts";
import type { FileDownloadFailed, StoredFile } from "#kit/stored-files.ts";
import { Effect, Fiber, FiberMap, Layer, Option, Schema } from "effect";

import {
  acceptedSourceIds,
  checkProtocolVersion,
  FILE_DOWNLOAD_ANSWER_WITHIN_MS,
  FILE_DOWNLOAD_PATH,
  fileDownloadRequestSchema,
  fileDownloadResponseSchema,
  PROTOCOL_VERSION_HEADER,
  SOURCE_ID_HEADER,
  SOURCE_MISMATCH_STATUS,
} from "@zotlit/protocol";
import type { FileDownloadResponse } from "@zotlit/protocol";
import { cannotFail } from "@zotlit/shared/cannot-fail";
import { failureFacts, logText } from "@zotlit/shared/log-text";
import { withLogCategory } from "@zotlit/shared/logging";

import { ZoteroEnv } from "#kit/env.ts";
import { ZoteroFiles } from "#kit/files.ts";
import { ZoteroServer } from "#kit/server.ts";
import { StoredFiles } from "#kit/stored-files.ts";
import { WalCheckpoint } from "#notify/freshness.ts";

const log = withLogCategory("file-download");

type Outcome =
  | "file"
  | "no file"
  | "not asked for"
  | "not marked"
  | "file sync off"
  | "not in the library";

const decodeRequest = Schema.decodeUnknownOption(fileDownloadRequestSchema);
const encodeResponse = Schema.encodeEffect(
  Schema.fromJsonString(fileDownloadResponseSchema),
);

const waitWhileDownloading = Effect.fnUntraced(function* (file: StoredFile) {
  while (yield* file.downloading) yield* Effect.sleep("200 millis");
});

/**
 * Zotero replaces the file of an item without a question, so only its own mark
 * permits a download: each other sync state can hold changes that were made on
 * this computer.
 */
const obtain = Effect.fnUntraced(function* (
  key: string,
  start: boolean,
): Effect.fn.Return<Outcome, FileDownloadFailed, StoredFiles> {
  const file = yield* (yield* StoredFiles).find(key);
  if (!file) return "not in the library";
  yield* waitWhileDownloading(file);
  if (!start) return "not asked for";
  if (!(yield* file.librarySyncsFiles)) return "file sync off";
  if (!(yield* file.markedToDownload)) return "not marked";
  const outcome = yield* file.download;
  // Another download of the file can begin first, and then this one does not.
  yield* waitWhileDownloading(file);
  return outcome;
});

export const layerFileDownload = Layer.effectDiscard(
  Effect.gen(function* () {
    const server = yield* ZoteroServer;
    const files = yield* StoredFiles;
    const wal = yield* WalCheckpoint;
    const { uri } = yield* ZoteroFiles;
    const { profileDir, dataDir } = yield* ZoteroEnv;
    const sourceIds = acceptedSourceIds(profileDir, dataDir, uri);
    const jobs = yield* FiberMap.make<string>();

    const follow = (key: string, { start }: { start: boolean }) =>
      obtain(key, start).pipe(
        Effect.flatMap((outcome) =>
          Effect.logInfo("Ended the download of a file for Obsidian").pipe(
            Effect.annotateLogs({ key: logText("key", key), outcome }),
          ),
        ),
        Effect.catchTag("FileDownloadFailed", ({ cause }) =>
          Effect.logWarning("Zotero could not download a file").pipe(
            Effect.annotateLogs({
              key: logText("key", key),
              ...failureFacts(cause),
            }),
          ),
        ),
        // The plugin reads the database file next, in some modes without the WAL.
        Effect.andThen(wal.writeChanges),
        Effect.provideService(StoredFiles, files),
        log,
      );

    const downloading = Effect.fnUntraced(function* (key: string) {
      const file = yield* files.find(key);
      return file !== undefined && (yield* file.downloading);
    });

    const answer = Effect.fnUntraced(function* ({
      headers,
      data,
    }: ServerRequest) {
      if (!checkProtocolVersion(headers[PROTOCOL_VERSION_HEADER]).ok)
        return { status: 426 };
      if (!sourceIds.includes(headers[SOURCE_ID_HEADER] ?? ""))
        return { status: SOURCE_MISMATCH_STATUS };
      const request = decodeRequest(data);
      if (Option.isNone(request)) return { status: 400 };
      const { start } = request.value;
      const keys = [...new Set(request.value.files)];
      for (const key of keys) {
        // A Companion that started again has no job for a download of the one before.
        if (start || (yield* downloading(key)))
          yield* FiberMap.run(jobs, key, follow(key, { start }), {
            onlyIfMissing: true,
          });
      }
      const running = () =>
        keys.flatMap((key) =>
          Option.toArray(FiberMap.getUnsafe(jobs, key)).map((job) => ({
            key,
            job,
          })),
        );
      yield* Effect.forEach(running(), ({ job }) => Fiber.await(job), {
        concurrency: "unbounded",
        discard: true,
      }).pipe(Effect.timeoutOption(FILE_DOWNLOAD_ANSWER_WITHIN_MS));
      const stillRunning: FileDownloadResponse["downloading"][number][] = [];
      for (const { key } of running()) {
        const file = yield* files.find(key);
        stillRunning.push({
          key,
          percent: file ? yield* file.percentDownloaded : 0,
        });
      }
      const json = yield* encodeResponse({
        downloading: stillRunning,
      }).pipe(cannotFail("each entry comes from this module"));
      return { status: 200, json };
    }, log);

    yield* server.post(FILE_DOWNLOAD_PATH, answer);
  }),
);
