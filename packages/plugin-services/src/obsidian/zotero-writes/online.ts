import type {
  ItemDeleted,
  ItemRead,
  RequestFailure,
  SettingRead,
  SettingWritten,
  WriteFailure,
} from "#core/zotero-writes/answers.ts";
import type { LibrarySource } from "#obsidian/library-source/tag.ts";
import { Effect, Schema } from "effect";
import { HttpClient } from "effect/http";

import type { RetryResponse } from "@zotlit/shared/retry-delay";
import { decodeRetryResponse } from "@zotlit/shared/retry-delay";
import type { Item } from "@zotlit/zotero-api";
import { parseIndexedKey } from "@zotlit/zotero-types/keys";

import type { ZoteroConnection, ZoteroReply } from "./connection.ts";
import type { WebApiClient } from "./web-api-client.ts";
import { webApiClient } from "./web-api-client.ts";

import { itemsWritten, NO_SETTING } from "#core/zotero-writes/answers.ts";
import { itemKeyOf } from "#core/zotero-writes/item-key.ts";

const TIMEOUT = "60 seconds";

export const connectOnline = Effect.fnUntraced(function* ({
  access,
  checkAccess,
  webApi,
}: Pick<
  LibrarySource["Service"],
  "access" | "checkAccess" | "webApi"
>): Effect.fn.Return<ZoteroConnection | null, never, HttpClient.HttpClient> {
  const now = yield* access;
  const key = yield* webApi;
  if (now.kind !== "known" || !key) return null;
  const { userID } = now.access;
  const http = yield* HttpClient.HttpClient;

  const groupOf = (indexedKey: string) =>
    parseIndexedKey(indexedKey)?.groupID ?? null;
  const myLibrary = { libraryType: "users" as const, libraryID: userID };
  const libraryOf = (indexedKey: string) => {
    const groupID = groupOf(indexedKey);
    return groupID === null
      ? myLibrary
      : { libraryType: "groups" as const, libraryID: groupID };
  };

  /** zotero.org leaves the notes out of the count when the key does not show them. */
  const withAllChildren = (indexedKey: string, item: Item): Item =>
    groupOf(indexedKey) !== null || now.access.library?.notes === true
      ? item
      : { ...item, meta: { ...item.meta, numChildren: undefined } };

  const ask = <A, E, Answer>(
    request: (client: WebApiClient) => Effect.Effect<A, E>,
    answerOf: (value: A) => Answer,
    failureOf: (status: number | null, error: unknown) => Answer,
  ): Effect.Effect<ZoteroReply<Answer>> =>
    Effect.gen(function* () {
      const seen: { response: RetryResponse | null } = { response: null };
      const client = yield* webApiClient(key, (response) => {
        seen.response = decodeRetryResponse(response);
      });
      const answer = yield* request(client).pipe(
        Effect.map((value) => answerOf(value)),
        Effect.timeout(TIMEOUT),
        Effect.tapError((error) =>
          Effect.logDebug("Zotero did not take a request", error),
        ),
        Effect.catch((error) =>
          Effect.succeed(failureOf(seen.response?.status ?? null, error)),
        ),
      );
      const { retryAfterMs = 0, backoffMs = 0 } = seen.response ?? {};
      const pauseMs = Math.max(retryAfterMs, backoffMs);
      return { answer, pauseMs: pauseMs > 0 ? pauseMs : null };
    }).pipe(Effect.provideService(HttpClient.HttpClient, http));

  return {
    target: userID,
    editKeepsVersion: false,
    readItem: (indexedKey) =>
      ask(
        ({ webApi }) =>
          webApi.items({
            params: libraryOf(indexedKey),
            query: {
              itemKey: itemKeyOf(indexedKey),
              limit: 1,
              includeTrashed: 1,
            },
          }),
        ({ body: [item], headers }): ItemRead =>
          item
            ? { kind: "item", item: withAllChildren(indexedKey, item) }
            : {
                kind: "no-item",
                libraryVersion: headers["last-modified-version"],
              },
        requestFailure,
      ),
    writeItems: (indexedKey, writes) =>
      ask(
        ({ webWrite }) =>
          webWrite.writeItems({
            params: libraryOf(indexedKey),
            payload: writes,
          }),
        ({ body }) => itemsWritten(body, writes.length),
        (status, error) => writes.map(() => writeFailure(status, error)),
      ),
    deleteItem: (indexedKey, version) =>
      ask(
        ({ webWrite }) =>
          webWrite.deleteItem({
            params: {
              ...libraryOf(indexedKey),
              itemKey: itemKeyOf(indexedKey),
            },
            headers: { "if-unmodified-since-version": version },
          }),
        ({ headers }): ItemDeleted => ({
          kind: "no-item",
          libraryVersion: headers["last-modified-version"],
        }),
        writeFailure,
      ),
    readSetting: (name) =>
      ask(
        ({ webApi }) =>
          webApi.setting({ params: { ...myLibrary, settingKey: name } }),
        ({ body }): SettingRead => ({ kind: "setting", ...body }),
        (status) => (status === 404 ? NO_SETTING : requestFailure(status)),
      ),
    writeSetting: (name, setting) =>
      ask(
        ({ webWrite }) =>
          webWrite.writeSetting({
            params: { ...myLibrary, settingKey: name },
            payload: setting,
          }),
        (): SettingWritten => ({ kind: "written" }),
        writeFailure,
      ),
    writesMyLibrary: Effect.succeed(now.access.library?.access === "edit"),
    whyForbidden: (indexedKey) =>
      Effect.map(checkAccess, (answer) => {
        const groupID = groupOf(indexedKey);
        const isReadOnly =
          groupID !== null &&
          answer?.access.kind === "known" &&
          answer.access.access.groups[groupID] === "group-read-only";
        return isReadOnly ? "read-only" : "unauthorized";
      }),
  };
});

/** For a library on disk, which syncs nothing that tells the access of the key. */
export const checkAndConnectOnline = Effect.fnUntraced(function* (
  source: Parameters<typeof connectOnline>[0],
) {
  const { kind } = yield* source.access;
  if (kind === "unknown") yield* source.checkAccess;
  return yield* connectOnline(source);
});

const hasText = Schema.is(Schema.Struct({ text: Schema.String }));

function requestFailure(status: number | null): RequestFailure {
  switch (status) {
    case null:
      return { kind: "no-answer" };
    case 403:
    case 404:
      return { kind: "forbidden" };
    case 429:
    case 503:
      return { kind: "busy" };
    default:
      return { kind: "failed" };
  }
}

function writeFailure(status: number | null, error: unknown): WriteFailure {
  switch (status) {
    case 400:
      return { kind: "invalid", message: hasText(error) ? error.text : "" };
    case 412:
      return { kind: "other-version" };
    case 413:
      return { kind: "too-large" };
    default:
      return requestFailure(status);
  }
}
