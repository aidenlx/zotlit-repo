import type { DownloadAnswer } from "#__fixtures__/zotero-file-download.ts";
import type { ZoteroFileRecord } from "#obsidian/zotero-files/file-record.ts";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { expect, it } from "@effect/vitest";
import { Effect, FileSystem, Layer } from "effect";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { basename, join } from "node:path";

import { MemoryDeviceStorage } from "@zotlit/obsidian-kit/__fixtures__/obsidian-device-storage.ts";
import { layerDeviceStorageFrom } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";

import { ZoteroFileDownload } from "./download.ts";
import { obtainZoteroFiles } from "./obtain.ts";

import { layerZoteroDownloads } from "#__fixtures__/zotero-file-download.ts";

const KEY = "PAPR2345";
const md5 = (content: string) =>
  createHash("md5").update(content).digest("hex");
const V1 = md5("v1");
const V2 = md5("v2");

const SERVER_HAS_V2: ZoteroFileRecord = {
  whenAbsent: "missing",
  librarySyncsFiles: true,
  downloadPending: false,
  syncedMd5: V1,
  serverMd5: V2,
  fileName: "paper.pdf",
};
const SERVER_HAS_V1: ZoteroFileRecord = { ...SERVER_HAS_V2, serverMd5: V1 };
const MARKED: ZoteroFileRecord = {
  ...SERVER_HAS_V2,
  whenAbsent: "not-downloaded",
  downloadPending: true,
};
const DOWNLOADED: ZoteroFileRecord = { ...SERVER_HAS_V2, syncedMd5: V2 };

const layerMemoryStorage = (storage = new MemoryDeviceStorage()) =>
  layerDeviceStorageFrom(storage);

const obtain = Effect.fnUntraced(function* ({
  record,
  onDisk,
  preview,
  zotero,
}: {
  record: ZoteroFileRecord;
  onDisk: string | null;
  preview?: boolean;
  zotero?: { record: ZoteroFileRecord; writes?: string };
}) {
  const fs = yield* FileSystem.FileSystem;
  const folder = yield* fs.makeTempDirectoryScoped();
  const path = join(folder, "paper.pdf");
  if (onDisk !== null) writeFileSync(path, onDisk);
  let asked = 0;
  const files = yield* obtainZoteroFiles(
    new Map([[KEY, { record, path, mayDownload: true }]]),
    { preview },
  ).pipe(
    Effect.provide([
      layerZoteroDownloads(() => {
        asked += 1;
        if (!zotero) return undefined;
        const { record: now, writes } = zotero;
        if (writes !== undefined)
          writeFileSync(join(folder, now.fileName!), writes);
        return now;
      }),
      layerMemoryStorage(),
    ]),
  );
  const file = files.get(KEY)!;
  return {
    name: basename(file.path!),
    problem: file.problem?.reason,
    syncedMd5: file.syncedMd5,
    asked,
  };
}, Effect.provide(NodeFileSystem.layer));

it.effect.each<{
  when: string;
  given: Parameters<typeof obtain>[0];
  expected: object;
}>([
  {
    when: "the marked file is the one of the server",
    given: { record: MARKED, onDisk: "v2" },
    expected: { syncedMd5: V2, asked: 0 },
  },
  {
    when: "Zotero downloads the new version",
    given: {
      record: MARKED,
      onDisk: "v1",
      zotero: { record: DOWNLOADED, writes: "v2" },
    },
    expected: { syncedMd5: V2, asked: 1 },
  },
  {
    when: "Zotero shortens the name of the file",
    given: {
      record: { ...MARKED, syncedMd5: null },
      onDisk: null,
      zotero: { record: { ...DOWNLOADED, fileName: "pap.pdf" }, writes: "v2" },
    },
    expected: { name: "pap.pdf", syncedMd5: V2, asked: 1 },
  },
  {
    when: "the storage does not have the new version",
    given: { record: MARKED, onDisk: "v1", zotero: { record: SERVER_HAS_V2 } },
    expected: { problem: "outdated", syncedMd5: V2, asked: 1 },
  },
  {
    when: "the storage did not have the new version before",
    given: { record: SERVER_HAS_V2, onDisk: "v1" },
    expected: { problem: "outdated", syncedMd5: V2, asked: 0 },
  },
  {
    when: "the storage has no file",
    given: {
      record: { ...MARKED, syncedMd5: null },
      onDisk: null,
      zotero: { record: { ...SERVER_HAS_V2, syncedMd5: null } },
    },
    expected: { problem: "missing", syncedMd5: V2, asked: 1 },
  },
  {
    when: "Zotero does not answer",
    given: { record: MARKED, onDisk: "v1" },
    expected: { problem: "outdated", syncedMd5: V2, asked: 1 },
  },
  {
    when: "the file changed on this computer",
    given: { record: SERVER_HAS_V2, onDisk: "v3" },
    expected: { syncedMd5: V1, asked: 0 },
  },
  {
    when: "only the mark tells that there is a new version",
    given: { record: { ...MARKED, serverMd5: null }, onDisk: "v1" },
    expected: { problem: "outdated", syncedMd5: undefined, asked: 1 },
  },
  {
    when: "nothing tells that there is a new version",
    given: { record: { ...SERVER_HAS_V2, serverMd5: null }, onDisk: "v1" },
    expected: { syncedMd5: V1, asked: 0 },
  },
  {
    when: "Zotero saves a download with other bytes than the server named, and uses it",
    given: {
      record: MARKED,
      onDisk: "v1",
      zotero: { record: DOWNLOADED, writes: "v" },
    },
    expected: { syncedMd5: V2, asked: 1 },
  },
  {
    when: "the user saves another file during the wait",
    given: {
      record: MARKED,
      onDisk: "v1",
      zotero: { record: SERVER_HAS_V2, writes: "v3" },
    },
    expected: { syncedMd5: V1, asked: 1 },
  },
  {
    when: "the user keeps the local file of a conflict during the wait",
    given: {
      record: MARKED,
      onDisk: "v3",
      zotero: { record: DOWNLOADED },
    },
    expected: { syncedMd5: V2, asked: 1 },
  },
  {
    when: "the caller only previews",
    given: { record: MARKED, onDisk: null, preview: true },
    expected: { problem: "not-downloaded", syncedMd5: V2, asked: 0 },
  },
])("gives the file that a note can use when $when", ({ given, expected }) =>
  Effect.gen(function* () {
    const obtained = yield* obtain(given);
    expect(obtained).toEqual({
      name: "paper.pdf",
      problem: undefined,
      ...expected,
    });
  }),
);

it.effect.each([
  {
    file: "that another sync replaced",
    before: SERVER_HAS_V1,
    now: DOWNLOADED,
    bytes: "v2",
    expected: { problem: undefined, syncedMd5: V2 },
  },
  {
    file: "that the user edited",
    before: SERVER_HAS_V2,
    now: SERVER_HAS_V2,
    bytes: "v3",
    expected: { problem: undefined, syncedMd5: V1 },
  },
  {
    file: "that got a newer version in Zotero",
    before: SERVER_HAS_V1,
    now: SERVER_HAS_V2,
    bytes: "v1",
    expected: { problem: { reason: "outdated" }, syncedMd5: V2 },
  },
])(
  "looks after the wait for one file also at a file $file",
  ({ before, now, bytes, expected }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const folder = yield* fs.makeTempDirectoryScoped();
      const figure = join(folder, "paper.pdf");
      writeFileSync(figure, "v1");
      const files = yield* obtainZoteroFiles(
        new Map([
          [KEY, { record: MARKED, path: null, mayDownload: true }],
          ["FGRE2345", { record: before, path: figure, mayDownload: true }],
        ]),
      ).pipe(
        Effect.provide([
          Layer.succeed(ZoteroFileDownload, {
            download: (toDownload, toReadAgain) =>
              Effect.sync(() => {
                expect(toDownload).toEqual([KEY]);
                writeFileSync(figure, bytes);
                return new Map(toReadAgain.map((key) => [key, now]));
              }),
          }),
          layerMemoryStorage(),
        ]),
      );
      expect(files.get("FGRE2345")).toMatchObject(expected);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
);

it.effect("reads no bytes of a file that the server did not change", () =>
  Effect.gen(function* () {
    const files = yield* obtainZoteroFiles(
      new Map([[KEY, { record: DOWNLOADED, path: "/p", mayDownload: true }]]),
    ).pipe(
      Effect.provide([
        layerZoteroDownloads(),
        layerMemoryStorage(),
        FileSystem.layerNoop({ exists: () => Effect.succeed(true) }),
      ]),
    );
    expect(files.get(KEY)).toMatchObject({ problem: undefined, syncedMd5: V2 });
  }),
);

/** After an upload of the attachment without a change, Zotero keeps no answer of the server. */
const SERVER_NOT_KNOWN: ZoteroFileRecord = {
  ...SERVER_HAS_V2,
  serverMd5: null,
};

interface LaterLook {
  record: ZoteroFileRecord;
  /** `null` when the file is gone. */
  writtenBefore?: string | null;
  problem: string | undefined;
  preview?: boolean;
  downloadAnswer?: DownloadAnswer;
}

it.effect.each<{
  story: string;
  looks: readonly LaterLook[];
  kept: string | undefined;
}>([
  {
    story: "the server named a new version, and Zotero forgot it",
    looks: [
      { record: SERVER_HAS_V2, writtenBefore: "v1", problem: "outdated" },
      { record: SERVER_NOT_KNOWN, problem: "outdated" },
      { record: SERVER_NOT_KNOWN, problem: "outdated" },
    ],
    kept: V1,
  },
  {
    story: "the server named the old bytes again",
    looks: [
      { record: SERVER_HAS_V2, writtenBefore: "v1", problem: "outdated" },
      { record: SERVER_HAS_V1, problem: undefined },
      { record: SERVER_NOT_KNOWN, problem: undefined },
    ],
    kept: undefined,
  },
  {
    story: "the server named the old bytes again while the file was gone",
    looks: [
      { record: SERVER_HAS_V2, writtenBefore: "v1", problem: "outdated" },
      {
        record: SERVER_HAS_V1,
        writtenBefore: null,
        problem: "missing",
      },
      { record: SERVER_NOT_KNOWN, writtenBefore: "v1", problem: undefined },
    ],
    kept: undefined,
  },
  {
    story: "the bytes changed",
    looks: [
      { record: SERVER_HAS_V2, writtenBefore: "v1", problem: "outdated" },
      { record: SERVER_NOT_KNOWN, writtenBefore: "v3", problem: undefined },
      { record: SERVER_NOT_KNOWN, writtenBefore: "v1", problem: undefined },
    ],
    kept: undefined,
  },
  {
    story: "the user turned off the file sync of Zotero, and on again",
    looks: [
      { record: SERVER_HAS_V2, writtenBefore: "v1", problem: "outdated" },
      {
        record: { ...SERVER_NOT_KNOWN, librarySyncsFiles: false },
        problem: undefined,
      },
      { record: SERVER_NOT_KNOWN, problem: "outdated" },
    ],
    kept: V1,
  },
  {
    story: "the storage did not have the new version after Cancel",
    looks: [
      { record: SERVER_HAS_V2, writtenBefore: "v1", problem: "outdated" },
      {
        record: MARKED,
        problem: "cancelled",
        downloadAnswer: () => "cancelled",
      },
      { record: SERVER_NOT_KNOWN, problem: "outdated" },
    ],
    kept: V1,
  },
  {
    story: "the download came after Cancel",
    looks: [
      {
        record: MARKED,
        problem: "cancelled",
        downloadAnswer: () => "cancelled",
      },
      { record: DOWNLOADED, writtenBefore: "v2", problem: undefined },
    ],
    kept: undefined,
  },
  {
    story: "the bytes that Zotero will replace are unknown",
    looks: [{ record: MARKED, writtenBefore: "v3", problem: "outdated" }],
    kept: undefined,
  },
  {
    story: "a preview found the old version",
    looks: [
      {
        record: SERVER_HAS_V2,
        writtenBefore: "v1",
        problem: "outdated",
        preview: true,
      },
    ],
    kept: undefined,
  },
  {
    story: "a preview found that the server named the old bytes again",
    looks: [
      { record: SERVER_HAS_V2, writtenBefore: "v1", problem: "outdated" },
      { record: SERVER_HAS_V1, problem: undefined, preview: true },
    ],
    kept: V1,
  },
  {
    story: "the storage has no file",
    looks: [
      {
        record: MARKED,
        problem: "missing",
        downloadAnswer: () => SERVER_HAS_V2,
      },
    ],
    kept: undefined,
  },
])("keeps only the md5 of an outdated file: $story", ({ looks, kept }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const folder = yield* fs.makeTempDirectoryScoped();
    const path = join(folder, "paper.pdf");
    const storage = new MemoryDeviceStorage();
    for (const look of looks) {
      const { record, writtenBefore, problem, preview, downloadAnswer } = look;
      if (writtenBefore === null) yield* fs.remove(path);
      else if (writtenBefore !== undefined) writeFileSync(path, writtenBefore);
      const found = yield* obtainZoteroFiles(
        new Map([
          [KEY, { record, path, mayDownload: downloadAnswer !== undefined }],
        ]),
        { preview },
      ).pipe(
        Effect.map((files) => files.get(KEY)!.problem?.reason),
        Effect.catchTag("ZoteroDownloadCancelled", () =>
          Effect.succeed("cancelled"),
        ),
        Effect.provide([
          layerZoteroDownloads(downloadAnswer),
          layerMemoryStorage(storage),
        ]),
      );
      expect(found).toBe(problem);
    }
    expect([...storage.values.values()]).toEqual(
      kept === undefined ? [] : [JSON.stringify([[KEY, kept]])],
    );
  }).pipe(Effect.provide(NodeFileSystem.layer)),
);

it.effect(
  "knows no version for a picture of a missing file whose last one was outdated",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const folder = yield* fs.makeTempDirectoryScoped();
      const path = join(folder, "paper.pdf");
      const look = (record: ZoteroFileRecord) =>
        Effect.map(
          obtainZoteroFiles(
            new Map([[KEY, { record, path, mayDownload: false }]]),
          ),
          (files) => files.get(KEY),
        );
      writeFileSync(path, "v1");
      yield* Effect.gen(function* () {
        yield* look(SERVER_HAS_V2);
        yield* fs.remove(path);
        const missing = { problem: { reason: "missing" } };
        const unknown = yield* look(SERVER_NOT_KNOWN);
        expect(unknown).toMatchObject({
          ...missing,
          syncedMd5: undefined,
        });
        const named = yield* look(SERVER_HAS_V1);
        expect(named).toMatchObject({
          ...missing,
          syncedMd5: V1,
        });
      }).pipe(Effect.provide([layerZoteroDownloads(), layerMemoryStorage()]));
    }).pipe(Effect.provide(NodeFileSystem.layer)),
);

it.effect("keeps the 1000 files that it added last", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const folder = yield* fs.makeTempDirectoryScoped();
    const path = join(folder, "paper.pdf");
    writeFileSync(path, "v1");
    const keys = Array.from({ length: 1001 }, (_, i) => `PAPR${i}`);
    // Each character of a key can be a digit.
    keys[1] = "23456789";
    const storage = new MemoryDeviceStorage();
    yield* obtainZoteroFiles(
      new Map(
        keys.map((key) => [
          key,
          { record: SERVER_HAS_V2, path, mayDownload: false },
        ]),
      ),
    ).pipe(
      Effect.provide([layerZoteroDownloads(), layerMemoryStorage(storage)]),
    );
    const [kept] = storage.values.values();
    expect(JSON.parse(kept!)).toEqual(keys.slice(1).map((key) => [key, V1]));
  }).pipe(Effect.provide(NodeFileSystem.layer)),
);
