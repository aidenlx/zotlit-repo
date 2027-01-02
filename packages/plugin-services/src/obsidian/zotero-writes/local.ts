import type {
  ItemWrite,
  ItemWritten,
  RequestFailure,
  WriteFailure,
} from "#core/zotero-writes/answers.ts";
import type {
  LocalApiFailure,
  ZoteroLocalApi,
} from "#obsidian/zotero-local-api/service.ts";
import { Effect } from "effect";

import { formatIndexedKey, parseIndexedKey } from "@zotlit/zotero-types/keys";

import type { ZoteroConnection, ZoteroReply } from "./connection.ts";

import { libraryParams, libraryPath } from "#core/zotero-local-api/wire.ts";
import { itemsWritten, NO_SETTING } from "#core/zotero-writes/answers.ts";
import { itemKeyOf } from "#core/zotero-writes/item-key.ts";

const MY_LIBRARY = { groupID: null };

const libraryOf = (indexedKey: string) => ({
  groupID: parseIndexedKey(indexedKey)?.groupID ?? null,
});

export const connectLocal = Effect.fnUntraced(function* (
  api: ZoteroLocalApi["Service"],
): Effect.fn.Return<ZoteroConnection | null> {
  if ((yield* api.state).kind !== "available") yield* api.probe;
  const source = yield* api.demandSource;
  return source && connectionOf(api, source.serverID);
});

function connectionOf(
  api: ZoteroLocalApi["Service"],
  serverID: string,
): ZoteroConnection {
  const here = { expectedServerID: serverID };

  const isGone = (indexedKey: string) =>
    Effect.map(
      api.readItem(indexedKey, here),
      (now) => "failure" in now && now.failure.kind === "not-found",
    );
  /** The local API tells no code of its own for a parent that is not there. */
  const withMissingReference = Effect.fnUntraced(function* (
    indexedKey: string,
    { write, answer }: { write: ItemWrite; answer: ItemWritten },
  ): Effect.fn.Return<ItemWritten> {
    const parentItem = "parentItem" in write ? write.parentItem : undefined;
    if (typeof parentItem !== "string") return answer;
    if (answer.kind !== "invalid" && answer.kind !== "failed") return answer;
    const parentKey = formatIndexedKey(
      parentItem,
      libraryOf(indexedKey).groupID,
    );
    return (yield* isGone(parentKey)) ? { kind: "missing-reference" } : answer;
  });

  return {
    target: serverID,
    editKeepsVersion: true,
    readItem: Effect.fnUntraced(function* (indexedKey) {
      const now = yield* api.readItem(indexedKey, here);
      if ("value" in now) return reply({ kind: "item", item: now.value });
      if (now.failure.kind !== "not-found")
        return reply(requestFailure(now.failure));
      // The 404 of an item has no library version.
      const library = yield* api.readLibraryVersion(indexedKey, serverID);
      if ("value" in library)
        return reply({ kind: "no-item", libraryVersion: library.value });
      return reply(
        library.failure.kind === "not-found"
          ? { kind: "no-item", libraryVersion: 0 }
          : requestFailure(library.failure),
      );
    }),
    writeItems: Effect.fnUntraced(function* (indexedKey, writes) {
      const sent = yield* api.authorizedSend(
        {
          endpoint: "createItems",
          params: libraryParams(libraryOf(indexedKey)),
          payload: writes,
        },
        here,
      );
      const answers =
        "failure" in sent
          ? writes.map(() => writeFailure(sent.failure))
          : itemsWritten(sent.value.created!, writes.length);
      const told = yield* Effect.forEach(
        answers,
        (answer, index) =>
          withMissingReference(indexedKey, { write: writes[index]!, answer }),
        { concurrency: 1 },
      );
      return reply(told);
    }),
    deleteItem: Effect.fnUntraced(function* (indexedKey, version) {
      const sent = yield* api.authorizedSend(
        {
          endpoint: "deleteItem",
          params: {
            ...libraryParams(libraryOf(indexedKey)),
            itemKey: itemKeyOf(indexedKey),
          },
          version,
        },
        here,
      );
      return reply(
        "failure" in sent
          ? writeFailure(sent.failure)
          : { kind: "no-item", libraryVersion: sent.value.version },
      );
    }),
    readSetting: Effect.fnUntraced(function* (name) {
      const now = yield* api.readSetting(name, serverID);
      if ("value" in now) return reply({ kind: "setting", ...now.value });
      return reply(
        now.failure.kind === "not-found"
          ? NO_SETTING
          : requestFailure(now.failure),
      );
    }),
    writeSetting: Effect.fnUntraced(function* (name, setting) {
      const sent = yield* api.authorizedSend(
        {
          endpoint: "writeSetting",
          params: { ...libraryParams(MY_LIBRARY), settingKey: name },
          payload: setting,
        },
        here,
      );
      return reply(
        "failure" in sent ? writeFailure(sent.failure) : { kind: "written" },
      );
    }),
    writesMyLibrary: Effect.gen(function* () {
      const state = yield* api.state;
      const readOnly = yield* api.readOnlyLibraries;
      return (
        state.kind === "available" &&
        state.authorized &&
        !readOnly.has(libraryPath(MY_LIBRARY))
      );
    }),
    whyForbidden: (indexedKey) =>
      Effect.map(api.readOnlyLibraries, (libraries) =>
        libraries.has(libraryPath(libraryOf(indexedKey)))
          ? "read-only"
          : "unauthorized",
      ),
  };
}

const reply = <Answer>(answer: Answer): ZoteroReply<Answer> => ({
  answer,
  pauseMs: null,
});

function requestFailure({ kind }: LocalApiFailure): RequestFailure {
  switch (kind) {
    case "unauthorized":
    case "library-read-only":
      return { kind: "forbidden" };
    case "invalid-response":
      return { kind: "failed" };
    default:
      return { kind: "no-answer" };
  }
}

const writeFailure = (failure: LocalApiFailure): WriteFailure =>
  failure.kind === "conflict" || failure.kind === "not-found"
    ? { kind: "other-version" }
    : requestFailure(failure);
