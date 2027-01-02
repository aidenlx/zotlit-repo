import { expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";

import { ZOTERO_FILE_SYNC_STATE } from "@zotlit/db";
import type { AttachmentSyncState } from "@zotlit/db";
import type { ZoteroReadsApi } from "@zotlit/zotero-reads/client/service.ts";

import { fileProblem, zoteroFileRecords } from "./file-record.ts";

import { ZoteroPref } from "#core/zotero-pref/service.ts";

const PERSONAL = "PAPR2345";
const GROUP = "PAPR2345g42";

const recordsOf = (
  file: Partial<AttachmentSyncState>,
  prefs: Record<string, boolean> = {},
) =>
  zoteroFileRecords(
    {
      AttachmentSyncStates: (({ attachmentKeys }) =>
        Effect.succeed(
          new Map(
            attachmentKeys.map((key) => [
              key,
              {
                key: "PAPR2345",
                syncState: IN_SYNC,
                linkMode: 0,
                path: "storage:paper.pdf",
                syncedMd5: null,
                serverMd5: null,
                ...file,
              },
            ]),
          ),
        )) as ZoteroReadsApi["AttachmentSyncStates"],
    },
    [PERSONAL, GROUP],
  ).pipe(
    Effect.provide(
      Layer.mock(ZoteroPref, { get: (name) => Effect.succeed(prefs[name]) }),
    ),
  );

const { toDownload, forceDownload } = ZOTERO_FILE_SYNC_STATE;
const V1 = { md5: "v1" };
const TO_UPLOAD = 0;
const IN_SYNC = 2;

// Each row is what Zotero 9.0.3, 10.0.10 and 11.0 wrote in that step.
it.effect.each([
  {
    step: "the library got a new item",
    zotero: [toDownload, null, null, "v1"],
    problem: "not-downloaded",
  },
  {
    step: "Zotero downloaded v1",
    zotero: [IN_SYNC, "v1", "v1", "v1"],
  },
  {
    step: "the library got the metadata of v2",
    zotero: [forceDownload, "v1", "v1", "v2"],
    problem: "outdated",
  },
  {
    step: "the storage did not have v2",
    zotero: [IN_SYNC, "v1", "v1", "v2"],
    problem: "outdated",
  },
  {
    step: "the user reset the file sync history",
    zotero: [TO_UPLOAD, "v1", "v1", "v2"],
    problem: "outdated",
  },
  {
    step: "Zotero downloaded v2",
    zotero: [IN_SYNC, "v2", "v2", "v2"],
  },
  {
    step: "the file changed here, and Zotero did not see it",
    zotero: [IN_SYNC, "v3", "v2", "v2"],
  },
  {
    step: "the file changed here, and Zotero saw it",
    zotero: [TO_UPLOAD, "v3", "v2", "v2"],
  },
  {
    step: "the file changed here, and the server has v4",
    zotero: [forceDownload, "v3", "v2", "v4"],
    problem: "outdated",
  },
  {
    step: "Zotero marked a file again that is the one of the server",
    zotero: [toDownload, "v2", "v1", "v2"],
  },
  {
    step: "the storage had v3 before the library",
    zotero: [IN_SYNC, "v3", "v3", "v2"],
    problem: "outdated",
  },
  {
    step: "the server and this computer have no file",
    zotero: [IN_SYNC, null, "v3", null],
    problem: "missing",
  },
  {
    step: "the server md5 is not known, and Zotero marked the file",
    zotero: [forceDownload, "v1", "v1", null],
    problem: "outdated",
  },
  {
    step: "the server md5 is not known, and Zotero did not mark the file",
    zotero: [IN_SYNC, "v1", "v1", null],
  },
] as {
  step: string;
  zotero: [
    syncState: number,
    onDisk: string | null,
    syncedMd5: string | null,
    serverMd5: string | null,
  ];
  problem?: string;
}[])(
  "tells whether a note can use a file after this step: $step",
  ({ zotero: [syncState, onDisk, syncedMd5, serverMd5], problem }) =>
    Effect.gen(function* () {
      const records = yield* recordsOf({ syncState, syncedMd5, serverMd5 });
      for (const key of [PERSONAL, GROUP])
        expect(
          fileProblem(
            records.get(key)!,
            onDisk === null ? null : { md5: onDisk },
          )?.reason,
        ).toBe(problem);
    }),
);

it.effect.each([
  { off: "sync.storage.enabled", uses: PERSONAL, refuses: GROUP },
  { off: "sync.storage.groups.enabled", uses: GROUP, refuses: PERSONAL },
])(
  "uses the file on this computer when $off is off in Zotero",
  ({ off, uses, refuses }) =>
    Effect.gen(function* () {
      const records = yield* recordsOf(
        { syncState: toDownload, syncedMd5: "v1", serverMd5: "v2" },
        { [off]: false },
      );
      expect(fileProblem(records.get(uses)!, V1)).toBeUndefined();
      expect(fileProblem(records.get(refuses)!, V1)).toEqual({
        reason: "outdated",
      });
    }),
);

it.effect.each([
  { path: "storage:paper.pdf", fileName: "paper.pdf" },
  { path: "storage:../../paper.pdf", fileName: null },
  { path: null, fileName: null },
])("reads the file name of $path", ({ path, fileName }) =>
  Effect.gen(function* () {
    const records = yield* recordsOf({ path });
    expect(records.get(PERSONAL)!.fileName).toBe(fileName);
  }),
);
