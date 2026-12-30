import type {
  ReadAnswer,
  WriteAnswer,
} from "#core/unsent-annotation/answers.ts";
import type {
  LocalAccess,
  SenderAnswer,
} from "#core/unsent-annotation/delivery.ts";
import type { UnsentAnnotation } from "#core/unsent-annotation/model.ts";
import { Effect, Equal, Ref, Stream } from "effect";

import { libraryParams } from "@zotlit/plugin-services/core/zotero-local-api/wire.ts";
import type {
  LocalApiFailure,
  LocalWrite,
  ZoteroLocalApi,
} from "@zotlit/plugin-services/obsidian/zotero-local-api/service.ts";
import { parseIndexedKey } from "@zotlit/zotero-types/keys";

import type { SendTarget } from "./send-target.ts";
import { itemCopy } from "./units.ts";
import { itemKeyOf, writtenAnswer, writtenObject } from "./written-object.ts";
import type { ZoteroReply, ZoteroRequests } from "./zotero-requests.ts";

import { LOCAL_WRITE_ARRIVES_WITHIN_MS } from "#core/unsent-annotation/delivery.ts";
import { copyOf } from "#core/unsent-annotation/model.ts";

export const localZotero = Effect.fnUntraced(function* (
  api: ZoteroLocalApi["Service"],
  wakes: Stream.Stream<unknown>,
): Effect.fn.Return<SendTarget> {
  const last = yield* Ref.make<SenderAnswer>({
    access: { kind: "unknown" },
    serial: 0,
    era: 0,
  });
  const forgetRefusedWrites = api.probe;
  const access = Effect.gen(function* (): Effect.fn.Return<LocalAccess | null> {
    const state = yield* api.state;
    if (state.kind !== "available") return null;
    return {
      kind: "local",
      serverID: state.source.serverID,
      authorized: state.authorized,
      readOnlyLibraries: [...(yield* api.readOnlyLibraries)],
    };
  });
  const answered = (now: LocalAccess | null) =>
    Ref.updateAndGet(last, ({ serial, era }): SenderAnswer => ({
      access: now ?? { kind: "unknown" },
      serial: serial + 1,
      era,
    }));

  return {
    connection: Effect.gen(function* () {
      if ((yield* api.state).kind === "unavailable") yield* api.probe;
      const source = yield* api.demandSource;
      return (
        source && {
          target: source.serverID,
          requests: localRequests(api, source.serverID),
        }
      );
    }),
    answers: Stream.mergeAll(
      [
        Stream.succeed(undefined),
        api.capabilityChanges,
        api.writeRefusalsRetired,
      ],
      { concurrency: "unbounded" },
    ).pipe(
      Stream.mapEffect(() => Effect.flatMap(access, (now) => answered(now))),
    ),
    check: Effect.gen(function* () {
      const now = yield* access;
      if (!now) return null;
      if (!Equal.equals(now, (yield* Ref.get(last)).access))
        return yield* answered(now);
      yield* forgetRefusedWrites;
      const again = yield* access;
      return again && (yield* answered(again));
    }),
    // A Zotero that restarted with other data tells nothing by itself.
    wakes: Stream.tap(wakes, () =>
      Effect.flatMap(api.demandSource, (open) =>
        open ? api.probe : Effect.void,
      ),
    ),
    arrivesWithinMs: LOCAL_WRITE_ARRIVES_WITHIN_MS,
    restoresUnderNewKey: true,
  };
});

function localRequests(
  api: ZoteroLocalApi["Service"],
  serverID: string,
): ZoteroRequests {
  const here = { expectedServerID: serverID };
  const send = (request: LocalWrite) => api.authorizedSend(request, here);
  const libraryOf = ({ attachmentKey }: UnsentAnnotation) =>
    libraryParams({ groupID: parseIndexedKey(attachmentKey)?.groupID ?? null });

  /** An edit in Zotero can keep the version, so the version alone does not tell. */
  const notAsRead = Effect.fnUntraced(function* (
    record: UnsentAnnotation,
  ): Effect.fn.Return<WriteAnswer | null> {
    const now = yield* api.readItem(record.key, here);
    if ("failure" in now) return writeFailure(now.failure);
    return Equal.equals(itemCopy(now.value), copyOf(record))
      ? null
      : { kind: "other-version" };
  });
  /** The 404 of an item has no library version. */
  const noItem = Effect.fnUntraced(function* (
    record: UnsentAnnotation,
  ): Effect.fn.Return<ReadAnswer> {
    const library = yield* api.readLibraryVersion(record.key, serverID);
    if ("value" in library)
      return { kind: "no-item", libraryVersion: library.value };
    return library.failure.kind === "not-found"
      ? { kind: "no-item", libraryVersion: 0 }
      : readFailure(library.failure);
  });
  const isPdfGone = Effect.fnUntraced(function* (record: UnsentAnnotation) {
    const pdf = yield* api.readItem(record.attachmentKey, here);
    return "failure" in pdf && pdf.failure.kind === "not-found";
  });

  return {
    read: Effect.fnUntraced(function* (record) {
      const now = yield* api.readItem(record.key, here);
      if ("value" in now)
        return reply({ kind: "item", item: itemCopy(now.value) });
      return reply(
        now.failure.kind === "not-found"
          ? yield* noItem(record)
          : readFailure(now.failure),
      );
    }),
    save: Effect.fnUntraced(function* (record, request) {
      const isNew = request.kind === "create";
      const changed = isNew ? null : yield* notAsRead(record);
      if (changed) return reply(changed);
      const sent = yield* send({
        endpoint: "createItems",
        params: libraryOf(record),
        payload: [writtenObject(record, request)],
      });
      const answer =
        "failure" in sent
          ? writeFailure(sent.failure)
          : writtenAnswer(sent.value.created!);
      const isRefused = answer.kind === "refused" || answer.kind === "failed";
      return isNew && isRefused && (yield* isPdfGone(record))
        ? reply({ kind: "refused", refusal: { kind: "pdf-not-in-zotero" } })
        : reply(answer);
    }),
    remove: Effect.fnUntraced(function* (record, version) {
      const changed = yield* notAsRead(record);
      if (changed) return reply(changed);
      const itemKey = itemKeyOf(record.key);
      const sent = yield* send({
        endpoint: "deleteItem",
        params: { ...libraryOf(record), itemKey },
        version,
      });
      return "failure" in sent
        ? reply(writeFailure(sent.failure))
        : reply({ kind: "no-item", libraryVersion: sent.value.version });
    }),
  };
}

const reply = <Answer>(answer: Answer): ZoteroReply<Answer> => ({
  answer,
  pauseMs: null,
});

function readFailure({ kind }: LocalApiFailure) {
  switch (kind) {
    case "unauthorized":
    case "library-read-only":
      return { kind: "forbidden" } as const;
    case "invalid-response":
      return { kind: "failed" } as const;
    default:
      return { kind: "offline" } as const;
  }
}

const writeFailure = (failure: LocalApiFailure): WriteAnswer =>
  failure.kind === "conflict" || failure.kind === "not-found"
    ? { kind: "other-version" }
    : readFailure(failure);
