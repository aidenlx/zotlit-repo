import { Effect } from "effect";
import { vi } from "vitest";

import type { AnnotationSources, Attachment, Item } from "@zotlit/db";
import { MemoryDeviceStorage } from "@zotlit/obsidian-kit/__fixtures__/obsidian-device-storage.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import type {
  FileSyncSource,
  FileSyncSourceId,
} from "@zotlit/plugin-services/core/attachment-file/file-sync.ts";
import { WHOLE_FILE_LIMIT } from "@zotlit/plugin-services/core/attachment-file/zotero-storage.ts";
import type { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";
import type {
  AttachmentSource,
  Md5,
  RangedSource,
  WholeSource,
} from "@zotlit/plugin-services/worker/attachment-file/source.ts";
import {
  downloadOfBytes,
  SourceReadFailed,
} from "@zotlit/plugin-services/worker/attachment-file/source.ts";
import { DbUnavailable } from "@zotlit/zotero-reads/contract/db-unavailable.ts";

export interface SourceFile {
  readonly md5: Md5;
  readonly bytes: Uint8Array;
  readonly name: string;
}

export function serveR2(
  fileOf: (key: string) => SourceFile,
  entry: (key: string, range: string) => string = (key, range) =>
    `${key} ${range}`,
) {
  const r2 = {
    asked: [] as string[],
    inFlight: 0,
    most: 0,
    holdFrom: Number.POSITIVE_INFINITY,
    stallAt: -1,
    pieceBytes: Number.POSITIVE_INFINITY,
    removedFrom: Number.POSITIVE_INFINITY,
    removed: new Set<string>(),
    offline: false,
    release: () => {},
    requested: (count: number) =>
      Effect.promise(
        () =>
          new Promise<void>((resolve) => {
            if (r2.asked.length >= count) resolve();
            else waiting.push({ count, resolve });
          }),
      ),
  };
  const waiting: { count: number; resolve: () => void }[] = [];
  let gate = new Promise<void>((resolve) => {
    r2.release = resolve;
  });
  vi.stubGlobal(
    "fetch",
    async (input: Request | string, init?: RequestInit) => {
      const request = new Request(input, init);
      const key = new URL(request.url).pathname.split("/").at(-1)!;
      const range = request.headers.get("range") ?? "";
      const index = r2.asked.push(entry(key, range)) - 1;
      for (const wait of waiting)
        if (r2.asked.length >= wait.count) wait.resolve();
      r2.inFlight++;
      r2.most = Math.max(r2.most, r2.inFlight);
      try {
        if (index >= r2.holdFrom) await gate;
        if (r2.offline) throw new TypeError("Failed to fetch");
        if (index >= r2.removedFrom && r2.removed.has(key))
          return new Response(null, { status: 403 });
        const { bytes } = fileOf(key);
        const [start = 0, end = 0] = range.slice(6).split("-").map(Number);
        const half = bytes.slice(start, start + Math.ceil((end + 1 - start) / 2));
        let sent = start;
        return new Response(
          index === r2.stallAt
            ? new ReadableStream({
                type: "bytes",
                start: (body) => body.enqueue(half),
              })
            : new ReadableStream({
                type: "bytes",
                pull: (body) => {
                  const piece = bytes.slice(
                    sent,
                    Math.min(end + 1, sent + r2.pieceBytes),
                  );
                  sent += piece.byteLength;
                  body.enqueue(piece);
                  if (sent > end) body.close();
                },
              }),
          {
          status: 206,
          headers: {
            "content-range": `bytes ${start}-${end}/${bytes.byteLength}`,
          },
        });
      } finally {
        r2.inFlight--;
      }
    },
  );
  return {
    r2,
    reopen: () => {
      gate = new Promise<void>((resolve) => {
        r2.release = resolve;
      });
    },
  };
}

export function otherSource(
  asked: string[],
  fileOf: (key: string) => SourceFile,
): FileSyncSource {
  const ranged = (key: string): RangedSource => {
    const { md5, bytes } = fileOf(key);
    return {
      kind: "ranged",
      md5,
      size: bytes.byteLength,
      read: (offset, length) =>
        Effect.succeed(bytes.slice(offset, offset + length)),
    };
  };
  return {
    id: "webdav",
    shape: "ranged",
    need: Effect.succeed(null),
    locate: ({ key }) =>
      Effect.sync(() => {
        asked.push(key);
        return { kind: "file", name: fileOf(key).name, source: ranged(key) };
      }),
    network: (key) => Effect.succeed(ranged(key)),
    planEnded: Effect.succeed(false),
  };
}

export function storageSource(
  fileOf: (key: string) => SourceFile,
  options: {
    readonly overSize?: (key: string) => boolean;
    readonly download?: (
      key: string,
    ) => Effect.Effect<Uint8Array, SourceReadFailed>;
    readonly onLocate?: (key: string) => void;
    readonly onDownload?: (key: string) => void;
  } = {},
): FileSyncSource {
  const download =
    options.download ?? ((key: string) => Effect.succeed(fileOf(key).bytes));
  return {
    id: "zotero-storage",
    shape: "whole",
    need: Effect.succeed(null),
    locate: ({ key }) =>
      Effect.sync(() => {
        options.onLocate?.(key);
        if (options.overSize?.(key) === true)
          return {
            kind: "unavailable",
            reason: {
              kind: "over-size-limit",
              size: WHOLE_FILE_LIMIT + 1,
              limit: WHOLE_FILE_LIMIT,
            },
          };
        const { md5, bytes, name } = fileOf(key);
        return {
          kind: "file",
          name,
          source: {
            kind: "whole",
            md5,
            size: bytes.byteLength,
            download: downloadOfBytes(
              Effect.suspend(() => {
                options.onDownload?.(key);
                return download(key);
              }),
            ),
          },
        };
      }),
  };
}

export type SourceFailure =
  | "offline-at-half"
  | "waits-until-stopped"
  | "refused"
  | "offline-at-start";

export function scriptedSource(
  kind: FileSyncSourceId,
  file: SourceFile,
  {
    failure,
    log,
  }: {
    readonly failure: SourceFailure | "unreachable" | null;
    readonly log: string[];
  },
): FileSyncSource {
  const { md5, bytes, name } = file;
  const half = Math.floor(bytes.byteLength / 2);
  const failed = (reason: "offline" | "refused") =>
    SourceReadFailed.make({ reason, message: `The source read ${reason}` });
  const waits = Effect.andThen(
    Effect.sync(() => log.push("waiting")),
    Effect.never,
  );
  const locate = (source: AttachmentSource) => () =>
    Effect.sync(() => {
      log.push("locate");
      return failure === "unreachable"
        ? ({ kind: "unavailable", reason: { kind: "offline" } } as const)
        : ({ kind: "file", name, source } as const);
    });
  if (kind === "zotlit-cloud") {
    const source: RangedSource = {
      kind: "ranged",
      md5,
      size: bytes.byteLength,
      read: (offset, length) =>
        Effect.suspend(() => {
          log.push("read");
          if (failure === "waits-until-stopped") return waits;
          if (failure === "refused") return Effect.fail(failed("refused"));
          if (failure === "offline-at-start" || (failure === "offline-at-half" && offset >= half))
            return Effect.fail(failed("offline"));
          return Effect.succeed(bytes.slice(offset, offset + length));
        }),
    };
    return {
      id: kind,
      shape: "ranged",
      need: Effect.succeed(null),
      locate: locate(source),
      network: () => Effect.succeed(source),
      planEnded: Effect.succeed(false),
    };
  }
  const source: WholeSource = {
    kind: "whole",
    md5,
    size: bytes.byteLength,
    download: (write) =>
      Effect.gen(function* () {
        log.push("read");
        if (failure === "refused") return yield* failed("refused");
        if (failure === "offline-at-start") return yield* failed("offline");
        yield* write(bytes.slice(0, failure === null ? bytes.byteLength : half));
        if (failure === "waits-until-stopped") return yield* waits;
        if (failure === "offline-at-half") return yield* failed("offline");
      }),
  };
  return {
    id: kind,
    shape: "whole",
    need: Effect.succeed(null),
    locate: locate(source),
  };
}

type AttachmentSourcesRead =
  LibrarySource["Service"]["reads"]["AttachmentSources"];

export const attachmentSources = (
  replica: { readonly replicaFails?: boolean; readonly standalone?: boolean },
  extra: Partial<Attachment> = {},
): AttachmentSourcesRead =>
  (({ attachmentKeys }) =>
    replica.replicaFails
      ? Effect.fail(
          DbUnavailable.make({
            message: "The replica could not be read",
          }),
        )
      : Effect.succeed(
          stubService<AnnotationSources>("AnnotationSources", {
            attachments: attachmentKeys.map((indexedKey) =>
              stubService<Attachment>("Attachment", {
                indexedKey,
                parentItemID: replica.standalone ? null : 7,
                ...extra,
              }),
            ),
            parentItems: [
              stubService<Item>("Item", {
                itemID: 7,
                key: "PRNT2345",
                fields: {
                  itemType: "journalArticle",
                  title: "Notes on the <i>Analytical Engine</i>",
                },
              }),
            ],
          }),
        )) as AttachmentSourcesRead;

export const deviceWith = (entries: Iterable<readonly [string, unknown]>) => {
  const device = new MemoryDeviceStorage();
  for (const [key, value] of entries) device.saveLocalStorage(key, value);
  return device;
};
