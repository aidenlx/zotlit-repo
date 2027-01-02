import type { Scope } from "effect";
import { DateTime, Effect, Layer } from "effect";
import { expect } from "vitest";

import {
  databaseOf,
  layerDatabaseReads,
} from "@zotlit/plugin-services/obsidian/zotero-writes/__fixtures__/database-reads.ts";
import type { LastReadConnect } from "@zotlit/plugin-services/obsidian/zotero-writes/last-reads.ts";
import {
  LastReads,
  layerLastReads,
} from "@zotlit/plugin-services/obsidian/zotero-writes/last-reads.ts";

import type { ContractZotero } from "./contract.ts";
import { NO_HTTP } from "./contract.ts";

export const READ_AT = DateTime.makeUnsafe("2026-09-16T15:52:21.600Z");
export const READ_SECOND = 1789573942;

export interface ReadDatabase {
  readonly userID: number | null;
  readonly serverID: string | null;
}

export const openLastReads = Effect.fnUntraced(function* (
  targets: readonly LastReadConnect[],
  {
    database,
    http = NO_HTTP,
  }: {
    readonly database: ReadDatabase;
    readonly http?: ContractZotero["http"];
  },
) {
  const reads = layerDatabaseReads(
    databaseOf({ localUserKey: null, ...database }),
  );
  const services = yield* Layer.build(
    layerLastReads(targets).pipe(Layer.provide([reads, http])),
  );
  const lastReads = yield* LastReads.pipe(Effect.provideContext(services));
  return (attachmentKey: string, seconds = 0) =>
    lastReads.record({
      attachmentKey,
      serverID: database.serverID,
      instant: DateTime.add(READ_AT, { seconds }),
    });
});

const readerOf = ({ target, sendTarget, http }: ContractZotero) =>
  openLastReads([sendTarget.connection], {
    database:
      typeof target === "number"
        ? { userID: target, serverID: null }
        : { userID: null, serverID: target },
    http,
  });

const fileOf = (zotero: ContractZotero) =>
  zotero.makeItem({
    itemType: "attachment",
    linkMode: "imported_file",
    contentType: "application/pdf",
    title: "scan",
    filename: "scan.pdf",
  });

const keepsTheLatest = Effect.fnUntraced(function* (
  zotero: ContractZotero,
  file: string,
) {
  const read = yield* readerOf(zotero);
  const shows = (seconds: number | null) =>
    Effect.map(zotero.lastRead(file), (now) => expect(now).toBe(seconds));
  yield* shows(null);
  yield* read(file);
  yield* shows(READ_SECOND);
  yield* read(file, -60);
  yield* shows(READ_SECOND);
  yield* read(file, 60);
  yield* shows(READ_SECOND + 60);
});

type Case = (
  zotero: ContractZotero,
) => Effect.Effect<void, never, Scope.Scope>;

const keepsNone = Effect.fnUntraced(function* (
  zotero: ContractZotero,
  file: string,
) {
  const read = yield* readerOf(zotero);
  yield* read(file);
  const now = yield* zotero.lastRead(file);
  expect(now).toBeNull();
});

export const LAST_READ_CONTRACT: Readonly<Record<string, Case>> = {
  "keeps the latest read of a file of My Library where Zotero writes, and none on Zotero 9":
    Effect.fnUntraced(function* (zotero) {
      const file = yield* fileOf(zotero);
      if (zotero.hasWrites) return yield* keepsTheLatest(zotero, file);
      yield* keepsNone(zotero, file);
    }),

  "keeps the latest read of a file of a group only where its API accepts settings":
    Effect.fnUntraced(function* (zotero) {
      const file = yield* zotero.makeGroupFile;
      if (zotero.hasSettings) return yield* keepsTheLatest(zotero, file);
      yield* keepsNone(zotero, file);
    }),
};
