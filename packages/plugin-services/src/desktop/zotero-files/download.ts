import type { ZoteroFileRecord } from "#obsidian/zotero-files/file-record.ts";
import { Clock, Context, Deferred, Effect, Layer, Semaphore } from "effect";
import { HttpClientRequest, HttpClientResponse } from "effect/http";

import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { ZoteroHttp } from "@zotlit/plugin-kernel/zotero-http.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import {
  FILE_DOWNLOAD_ANSWER_WITHIN_MS,
  FILE_DOWNLOAD_PATH,
  fileDownloadResponseSchema,
  PROTOCOL_VERSION,
  PROTOCOL_VERSION_HEADER,
  SOURCE_ID_HEADER,
} from "@zotlit/protocol";
import type { FileDownloadRequest } from "@zotlit/protocol";
import { failureFacts } from "@zotlit/shared/log-text";
import { localOrigin } from "@zotlit/zotero-api/origin";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import { ZoteroDownloadCancelled } from "#core/zotero-files/refusal.ts";
import { ZoteroPref } from "#core/zotero-pref/service.ts";
import { zoteroFileRecords } from "#obsidian/zotero-files/file-record.ts";

const logged = withLogCategory("zotero-file-download");

const ANSWER_LIMIT_MS = 10 * FILE_DOWNLOAD_ANSWER_WITHIN_MS;
const QUIET_LIMIT_MS = 60_000;

const stopsWith = <B>(message: string, value: B) =>
  Effect.catch((error: Error) =>
    Effect.logInfo(message).pipe(
      Effect.annotateLogs({ ...failureFacts(error) }),
      Effect.as(value),
    ),
  );

type ZoteroFileRecords = ReadonlyMap<string, ZoteroFileRecord>;
const NO_RECORDS: ZoteroFileRecords = new Map();

export class ZoteroFileDownload extends Context.Service<
  ZoteroFileDownload,
  {
    /**
     * Waits while Zotero downloads the first files, then reads the records of
     * the second ones again. It gives none when Zotero did not answer. It fails
     * when the user cancels, and Zotero goes on with the download.
     */
    readonly download: (
      toDownload: readonly string[],
      toReadAgain: readonly string[],
    ) => Effect.Effect<ZoteroFileRecords, ZoteroDownloadCancelled>;
  }
>()("zotlit/zotero-files/ZoteroFileDownload") {}

export const layerZoteroFileDownload = Layer.effect(
  ZoteroFileDownload,
  Effect.gen(function* () {
    const http = yield* ZoteroHttp;
    const pref = yield* ZoteroPref;
    const reads = yield* ZoteroReads;
    const notifier = yield* Notifier;
    const oneNoticeAtATime = yield* Semaphore.make(1);

    const ask = Effect.fnUntraced(
      function* (files: readonly string[], start: boolean) {
        const { httpPort, sourceId } = yield* pref.current;
        if (httpPort === null || sourceId === null) return undefined;
        const request: FileDownloadRequest = { files, start };
        const response = yield* http.execute(
          HttpClientRequest.post(
            `${localOrigin(httpPort)}${FILE_DOWNLOAD_PATH}`,
          ).pipe(
            HttpClientRequest.setHeaders({
              [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION),
              [SOURCE_ID_HEADER]: sourceId,
            }),
            HttpClientRequest.bodyJsonUnsafe(request),
          ),
        );
        if (response.status !== 200) {
          yield* Effect.logInfo("Zotero refused to download files").pipe(
            Effect.annotateLogs({ status: response.status }),
          );
          return undefined;
        }
        return (yield* HttpClientResponse.schemaBodyJson(
          fileDownloadResponseSchema,
        )(response)).downloading;
      },
      Effect.timeout(ANSWER_LIMIT_MS),
      stopsWith("Could not ask Zotero to download files", undefined),
    );

    const waitFor = Effect.fnUntraced(function* (files: readonly string[]) {
      const first = yield* ask(files, true);
      if (first === undefined) return "no answer";
      const stop = yield* Deferred.make<void>();
      const notice = yield* notifier.progress;
      const actions = [
        {
          label: m.modal_cancel(),
          run: () => Deferred.doneUnsafe(stop, Effect.void),
        },
      ];
      const wait = Effect.gen(function* () {
        let downloading = first;
        let lastProgress = "";
        let quietSince = yield* Clock.currentTimeMillis;
        while (downloading.length > 0) {
          const percent = downloading.reduce(
            (sum, file) => sum + file.percent,
            100 * (files.length - downloading.length),
          );
          const progress = `${downloading.length} ${percent}`;
          const now = yield* Clock.currentTimeMillis;
          if (progress !== lastProgress) {
            lastProgress = progress;
            quietSince = now;
          } else if (now - quietSince >= QUIET_LIMIT_MS) {
            yield* Effect.logWarning("Zotero downloads no more of the files");
            return;
          }
          yield* notice.setMessage({
            title: m.zotero_file_download_waiting({ count: files.length }),
            progress:
              percent === 0
                ? "indeterminate"
                : { value: percent, max: 100 * files.length },
            actions,
          });
          const coming = downloading.map(({ key }) => key);
          downloading = (yield* ask(coming, false)) ?? [];
        }
      });
      yield* Effect.raceFirst(wait, Deferred.await(stop));
      if (Deferred.isDoneUnsafe(stop))
        return yield* ZoteroDownloadCancelled.make({});
      return "ended";
    }, Effect.scoped);

    const readAgain = Effect.fnUntraced(
      function* (files: readonly string[]) {
        yield* reads.refresh;
        const now = yield* reads.snapshot;
        return yield* zoteroFileRecords(now, files);
      },
      Effect.scoped,
      Effect.provideService(ZoteroPref, pref),
      stopsWith("Could not read the files of Zotero again", NO_RECORDS),
    );

    return ZoteroFileDownload.of({
      download: Effect.fn("ZoteroFileDownload.download")(function* (
        toDownload,
        toReadAgain,
      ) {
        const wait = yield* oneNoticeAtATime.withPermits(1)(
          waitFor(toDownload),
        );
        return wait === "ended" ? yield* readAgain(toReadAgain) : NO_RECORDS;
      }, logged),
    });
  }),
);
