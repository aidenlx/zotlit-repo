import { Effect } from "effect";
import { vi } from "vitest";

import type { AnnotationSources, Attachment, Item } from "@zotlit/db";
import { MemoryDeviceStorage } from "@zotlit/obsidian-kit/__fixtures__/obsidian-device-storage.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import type { FileSyncSource } from "@zotlit/plugin-services/core/attachment-file/file-sync.ts";
import { WHOLE_FILE_LIMIT } from "@zotlit/plugin-services/core/attachment-file/zotero-storage.ts";
import type { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";
import type {
  Md5,
  RangedSource,
  SourceReadFailed,
} from "@zotlit/plugin-services/worker/attachment-file/source.ts";
import { downloadOfBytes } from "@zotlit/plugin-services/worker/attachment-file/source.ts";
import { DbUnavailable } from "@zotlit/zotero-reads/contract/db-unavailable.ts";

/** A file that a source of the tests holds under an attachment key. */
export interface SourceFile {
  readonly md5: Md5;
  readonly bytes: Uint8Array;
  readonly name: string;
}

/**
 * R2 as the stand-in answers it: the asked range of the file of the asked
 * key, 206. `entry` names each request in `asked`.
 */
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
    /** Requests from this index on of an object in `removed` answer 403. */
    removedFrom: Number.POSITIVE_INFINITY,
    removed: new Set<string>(),
    offline: false,
    release: () => {},
    /** Waits until R2 has been asked `count` requests. */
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
        return new Response(bytes.slice(start, end + 1), {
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

/** A ranged source with the id of WebDAV that holds `fileOf`, and records each locate. */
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
  };
}

/**
 * Zotero storage as a whole source of each file that `fileOf` names:
 * `overSize` gives the reason of a file over the limit in place of the
 * file, and `download` answers what the source downloads, the bytes of the
 * file by default.
 */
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

type AttachmentSourcesRead =
  LibrarySource["Service"]["reads"]["AttachmentSources"];

/**
 * The read of the replica that names the item of each attachment: item 7,
 * PRNT2345. It fails while `replica.replicaFails` holds; `extra` adds to
 * each attachment.
 */
export const attachmentSources = (
  replica: { readonly replicaFails?: boolean },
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
                parentItemID: 7,
                ...extra,
              }),
            ),
            parentItems: [
              stubService<Item>("Item", {
                itemID: 7,
                key: "PRNT2345",
              }),
            ],
          }),
        )) as AttachmentSourcesRead;

/** A device storage that holds `entries`. */
export const deviceWith = (entries: Iterable<readonly [string, unknown]>) => {
  const device = new MemoryDeviceStorage();
  for (const [key, value] of entries) device.saveLocalStorage(key, value);
  return device;
};
