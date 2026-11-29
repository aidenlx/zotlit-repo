import { it } from "@effect/vitest";
import { Context, Effect, Layer, Stream } from "effect";
import { expect } from "vitest";

import { USER_LIBRARY_ID } from "@zotlit/db";
import type { Library } from "@zotlit/db";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import type { ZoteroPrefSnapshot } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import { LibraryScope } from "@zotlit/plugin-services/obsidian/library-scope/service.ts";
import { NoteIndex } from "@zotlit/plugin-services/obsidian/note-index/service.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import {
  inProcessClient,
  memoryOpener,
} from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import { layerZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import {
  MY_LIBRARY_SCOPE,
  resolveLibraryScope,
} from "@zotlit/zotero-reads/contract/library-scope.ts";
import type { ZoteroReadsClient } from "@zotlit/zotero-reads/contract/rpc.ts";
import { layerRcRef } from "@zotlit/zotero-reads/worker/connection.ts";

import { readMigrationVerificationData } from "./migration-data.ts";

import { serviceStubs } from "#__fixtures__/service-stubs.ts";
import { defaults } from "#__fixtures__/settings.ts";

const SEED = `
  insert into version (schema, version) values ('userdata', 129);
  insert into libraries (libraryID, type, version, clientVersion)
    values (1, 'user', 1, 1), (2, 'group', 1, 1);
  insert into groups (groupID, libraryID, name) values (900, 2, 'Lab');
  insert into itemTypes (itemTypeID, typeName) values (1, 'journalArticle');
  insert into fieldsCombined (fieldID, fieldName, custom)
    values (10, 'title', 0), (11, 'citationKey', 0);
  insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key)
    values
      (1, 1, '2024-01-01 00:00:00', '2024-02-01 00:00:00', 1, 'MAIN2345'),
      (3, 1, '2024-01-01 00:00:00', '2024-01-03 00:00:00', 1, 'RELA2345'),
      (4, 1, '2024-01-01 00:00:00', '2024-01-02 00:00:00', 1, 'LATE2345'),
      (300, 1, '2024-01-01 00:00:00', '2024-03-01 00:00:00', 2, 'GRPITEMS');
  insert into itemDataValues (valueID, value)
    values (1, 'Main Study'), (2, 'Alpha Paper'), (3, 'rela2024');
  insert into itemData (itemID, fieldID, valueID)
    values (1, 10, 1), (3, 10, 2), (3, 11, 3);
`;

const ANNOTATION_SEED = `
  insert into itemTypes (itemTypeID, typeName)
    values (2, 'attachment'), (4, 'annotation');
  insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key)
    values
      (90, 2, '2024-01-01 00:00:00', '2024-01-01 00:00:00', 1, 'ATCH2345'),
      (91, 4, '2024-01-01 00:00:00', '2024-01-01 00:00:00', 1, 'ANNT2345');
  insert into itemAttachments (itemID, parentItemID, linkMode, contentType, path)
    values (90, 3, 0, 'application/pdf', 'storage:paper.pdf');
  insert into itemAnnotations (itemID, parentItemID, type, text, comment, color, pageLabel, sortIndex, position, isExternal)
    values (91, 90, 1, 'Marked text', null, '#ffd400', '1', '00000|000000|00001', '{"pageIndex":0,"rects":[[0,0,10,10]]}', 0);
`;

const KEYS: Record<number, string> = {
  1: "MAIN2345",
  3: "RELA2345",
  4: "LATE2345",
};

const visit = (key: string) => [
  `candidate ${key}`,
  `read ${key}`,
  `read ${key}`,
  `render ${key}`,
  `read ${key}`,
  `render ${key}`,
];

it.effect.each([
  { name: "note", annotation: false, hasAnnotation: false },
  { name: "annotation", annotation: true, hasAnnotation: true },
  { name: "annotation fallback", annotation: true, hasAnnotation: false },
])(
  "verifies $name lazily, reading its Citation before rendering",
  ({ annotation, hasAnnotation }) =>
    Effect.gen(function* () {
      const events: string[] = [];
      const client = inProcessClient(
        layerRcRef(
          memoryOpener(() => (hasAnnotation ? SEED + ANNOTATION_SEED : SEED))
            .open,
        ),
        { sliceSize: 1 },
      ).pipe(
        Effect.map(
          (client): ZoteroReadsClient =>
            new Proxy(
              {
                ...client,
                ItemsByIndexedKeys: ((payload: {
                  readonly indexedKeys: readonly string[];
                }) => {
                  events.push(`read ${payload.indexedKeys.join()}`);
                  return client.ItemsByIndexedKeys(payload);
                }) as unknown as ZoteroReadsClient["ItemsByIndexedKeys"],
                NoteSource: ((payload: { readonly itemID: number }) => {
                  events.push(`render ${KEYS[payload.itemID]}`);
                  return payload.itemID === 1
                    ? Effect.succeed(null)
                    : client.NoteSource(payload);
                }) as unknown as ZoteroReadsClient["NoteSource"],
              },
              {
                get(target, key, receiver) {
                  if (key !== "DisplayRefs")
                    return Reflect.get(target, key, receiver);
                  return (
                    payload: Parameters<ZoteroReadsClient["DisplayRefs"]>[0],
                  ) =>
                    target.DisplayRefs(payload).pipe(
                      Stream.tap((slice) =>
                        Effect.sync(() => {
                          for (const { ref } of slice)
                            if (ref) events.push(`candidate ${ref.indexedKey}`);
                        }),
                      ),
                    );
                },
              },
            ),
        ),
      );
      const reads = yield* Layer.build(layerZoteroReads(client));
      const data = yield* readMigrationVerificationData({
        annotation,
      }).pipe(
        Effect.provideContext(
          serviceStubs(
            reads,
            Context.make(
              PluginSettings,
              stubService<PluginSettings["Service"]>("PluginSettings", {
                current: Effect.succeed(defaults),
              }),
            ),
            Context.make(
              NoteIndex,
              stubService<NoteIndex["Service"]>("NoteIndex", {
                whenIndexed: Effect.void,
                getNotesByItemKey: () => Effect.succeed([]),
                getImportedNoteByNoteKey: () => Effect.succeed([]),
              }),
            ),
            Context.make(
              ZoteroPref,
              stubService<ZoteroPref["Service"]>("ZoteroPref", {
                current: Effect.succeed(
                  stubService<ZoteroPrefSnapshot>("ZoteroPrefSnapshot", {
                    dataDir: "",
                    baseAttachmentPath: null,
                  }),
                ),
              }),
            ),
          ),
        ),
        Effect.provideService(
          LibraryScope,
          stubService<LibraryScope["Service"]>("LibraryScope", {
            resolveLibraries: (libraries: readonly Library[]) =>
              Effect.sync(() =>
                resolveLibraryScope(libraries, MY_LIBRARY_SCOPE),
              ),
          }),
        ),
      );

      expect(data).toMatchObject({
        note: { key: "RELA2345" },
        filename: { key: "RELA2345" },
        annotation: hasAnnotation ? { key: "ANNT2345" } : null,
        citation: [
          {
            citationKey: "rela2024",
            item: { libraryID: USER_LIBRARY_ID, indexedKey: "RELA2345" },
          },
        ],
      });
      expect(events).toEqual([
        ...visit("MAIN2345"),
        ...visit("RELA2345"),
        ...(annotation && !hasAnnotation ? visit("LATE2345") : []),
      ]);
    }),
);
