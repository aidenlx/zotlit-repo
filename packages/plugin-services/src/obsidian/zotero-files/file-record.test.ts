import { expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";

import { ZOTERO_FILE_SYNC_STATE } from "@zotlit/db";
import type { ZoteroReadsApi } from "@zotlit/zotero-reads/client/service.ts";

import { fileProblem, zoteroFileRecords } from "./file-record.ts";

import { ZoteroPref } from "#core/zotero-pref/service.ts";

const PERSONAL = {
  libraryID: 1,
  groupID: null,
  key: "PAPR2345",
  indexedKey: "PAPR2345",
};
const GROUP = {
  libraryID: 2,
  groupID: 42,
  key: "PAPR2345",
  indexedKey: "42:PAPR2345",
};

const recordsOf = (
  syncState: number | null,
  prefs: Record<string, boolean> = {},
) =>
  zoteroFileRecords(
    {
      AttachmentSyncStates: (({ keys }: { keys: readonly string[] }) =>
        Effect.succeed(
          syncState === null ? [] : keys.map((key) => ({ key, syncState })),
        )) as ZoteroReadsApi["AttachmentSyncStates"],
    },
    [PERSONAL, GROUP],
  ).pipe(
    Effect.provide(
      Layer.mock(ZoteroPref, { get: (name) => Effect.succeed(prefs[name]) }),
    ),
  );

const { toDownload, forceDownload } = ZOTERO_FILE_SYNC_STATE;
const IN_SYNC = 2;
const TO_UPLOAD = 0;

it.effect.each([
  { state: toDownload, absent: "not-downloaded", present: "outdated" },
  { state: forceDownload, absent: "not-downloaded", present: "outdated" },
  { state: IN_SYNC, absent: "missing", present: undefined },
  { state: TO_UPLOAD, absent: "missing", present: undefined },
  { state: null, absent: "missing", present: undefined },
] as const)(
  "tells why a note cannot use a file in the sync state $state",
  ({ state, absent, present }) =>
    Effect.gen(function* () {
      const records = yield* recordsOf(state);
      for (const { indexedKey } of [PERSONAL, GROUP]) {
        const record = records.get(indexedKey)!;
        expect(fileProblem(record, false)?.reason).toBe(absent);
        expect(fileProblem(record, true)?.reason).toBe(present);
      }
    }),
);

it.effect.each([
  {
    off: "sync.storage.enabled",
    uses: PERSONAL.indexedKey,
    refuses: GROUP.indexedKey,
  },
  {
    off: "sync.storage.groups.enabled",
    uses: GROUP.indexedKey,
    refuses: PERSONAL.indexedKey,
  },
])(
  "uses the file on this computer when $off is off in Zotero",
  ({ off, uses, refuses }) =>
    Effect.gen(function* () {
      const records = yield* recordsOf(toDownload, { [off]: false });
      expect(fileProblem(records.get(uses)!, true)).toBeUndefined();
      expect(fileProblem(records.get(refuses)!, true)).toEqual({
        reason: "outdated",
      });
    }),
);
