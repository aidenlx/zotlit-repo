import type { DatabaseAnswer } from "#obsidian/annotation-repository/core/model.ts";
import type { Scope } from "effect";
import { Effect, FiberSet, Stream } from "effect";

import type { Annotation } from "@zotlit/db";
import { changed } from "@zotlit/zotero-reads/client/events.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import type { Row, RowSource } from "./lists.ts";
import { rowUnits } from "./units.ts";

import {
  databaseRows,
  databaseRowsResolver,
} from "#obsidian/annotation-repository/core/bridge.ts";
import {
  databaseAnnotationSource,
  toRecord,
} from "#obsidian/annotation-repository/core/model.ts";

export const replicaRows = Effect.gen(function* (): Effect.fn.Return<
  RowSource,
  never,
  ZoteroReads | Scope.Scope
> {
  const reads = yield* ZoteroReads;
  const fibers = yield* FiberSet.make();
  const partition = {
    databaseGeneration: 0,
    databaseRows: databaseRowsResolver(reads, fibers, "web-api"),
  };

  return {
    rowsOf: Effect.fnUntraced(function* (attachmentKey) {
      let answer: DatabaseAnswer;
      let generation: number;
      do {
        generation = partition.databaseGeneration;
        answer = yield* databaseRows(partition, attachmentKey);
      } while (generation !== partition.databaseGeneration);
      const { found, libraries, database } = answer;
      const source = yield* databaseAnnotationSource(
        attachmentKey,
        libraries,
        database,
      );
      return {
        source,
        contentType: found.attachment?.contentType ?? "",
        target: found.accountUserID,
        libraryVersion:
          libraries.find(({ libraryID }) => libraryID === source.libraryID)
            ?.version ?? 0,
        byKey: rowsIn(
          attachmentKey,
          found,
          ({ syncedVersion }) => syncedVersion,
        ),
      };
    }),
    isBehind: () => false,
    tellPictures: () => Effect.void,
    beforeRefresh: Effect.void,
    changes: Stream.tap(changed(reads), () =>
      Effect.sync(() => {
        partition.databaseGeneration += 1;
      }),
    ),
    excerptPixelsChanged: Stream.never,
  };
});

export function rowsIn(
  attachmentKey: string,
  { attachment, annotations, accountUserID: userID }: DatabaseAnswer["found"],
  versionOf: (annotation: Annotation) => number,
): ReadonlyMap<string, Row> {
  const contentType = attachment?.contentType ?? "";
  return new Map(
    annotations.map((annotation) => {
      const record = toRecord(annotation, {
        attachmentKey,
        contentType,
        userID,
      });
      return [
        record.key,
        {
          record,
          copy: {
            version: versionOf(annotation),
            fields: rowUnits(annotation, record),
            trashed: false,
          },
        },
      ];
    }),
  );
}
