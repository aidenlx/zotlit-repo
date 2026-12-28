import type {
  ReadAnswer,
  SaveRequest,
  WriteAnswer,
} from "#core/unsent-annotation/answers.ts";
import type { UnsentAnnotation } from "#core/unsent-annotation/model.ts";
import { Effect, Schema } from "effect";
import { HttpClient } from "effect/http";

import type { WebApiAccess } from "@zotlit/plugin-services/core/attachment-file/zotero-storage.ts";
import type { RetryResponse } from "@zotlit/shared/retry-delay";
import { decodeRetryResponse } from "@zotlit/shared/retry-delay";
import { parseIndexedKey } from "@zotlit/zotero-types/keys";

import { itemCopy } from "./units.ts";
import type { AnnotationClient } from "./web-api-client.ts";
import { annotationClient } from "./web-api-client.ts";
import { itemKeyOf, writtenAnswer, writtenObject } from "./written-object.ts";

const TIMEOUT = "60 seconds";

interface ZoteroAccount {
  readonly userID: number;
  readonly webApi: WebApiAccess;
}

export interface ZoteroReply<Answer> {
  readonly answer: Answer;
  readonly pauseMs: number | null;
}

export interface ZoteroRequests {
  read(record: UnsentAnnotation): Effect.Effect<ZoteroReply<ReadAnswer>>;
  save(
    record: UnsentAnnotation,
    request: SaveRequest,
  ): Effect.Effect<ZoteroReply<WriteAnswer>>;
  remove(
    record: UnsentAnnotation,
    version: number,
  ): Effect.Effect<ZoteroReply<WriteAnswer>>;
}

export const makeZoteroRequests = (
  { userID, webApi: access }: ZoteroAccount,
  http: HttpClient.HttpClient,
): ZoteroRequests => {
  const libraryOf = ({ attachmentKey }: UnsentAnnotation) => {
    const groupID = parseIndexedKey(attachmentKey)?.groupID ?? null;
    return groupID === null
      ? { libraryType: "users" as const, libraryID: userID }
      : { libraryType: "groups" as const, libraryID: groupID };
  };

  const ask = <A, E, Answer>(
    request: (client: AnnotationClient) => Effect.Effect<A, E>,
    answerOf: (value: A) => Answer,
    failureOf: (status: number | null, error: unknown) => Answer,
  ): Effect.Effect<ZoteroReply<Answer>> =>
    Effect.gen(function* () {
      const seen: { response: RetryResponse | null } = { response: null };
      const client = yield* annotationClient(access, (response) => {
        seen.response = decodeRetryResponse(response);
      });
      const answer = yield* request(client).pipe(
        Effect.map((value) => answerOf(value)),
        Effect.timeout(TIMEOUT),
        Effect.tapError((error) =>
          Effect.logDebug("Zotero did not take an annotation request", error),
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
    read: (record) =>
      ask(
        ({ webApi }) =>
          webApi.items({
            params: libraryOf(record),
            query: {
              itemKey: itemKeyOf(record.key),
              limit: 1,
              includeTrashed: 1,
            },
          }),
        ({ body: [item], headers }): ReadAnswer =>
          item
            ? { kind: "item", item: itemCopy(item) }
            : {
                kind: "no-item",
                libraryVersion: headers["last-modified-version"],
              },
        readFailure,
      ),
    save: (record, request) =>
      ask(
        ({ webWrite }) =>
          webWrite.writeItems({
            params: libraryOf(record),
            payload: [writtenObject(record, request)],
          }),
        ({ body }) => writtenAnswer(body),
        writeFailure,
      ),
    remove: (record, version) =>
      ask(
        ({ webWrite }) =>
          webWrite.deleteItem({
            params: { ...libraryOf(record), itemKey: itemKeyOf(record.key) },
            headers: { "if-unmodified-since-version": version },
          }),
        ({ headers }): WriteAnswer => ({
          kind: "no-item",
          libraryVersion: headers["last-modified-version"],
        }),
        writeFailure,
      ),
  };
};

const hasText = Schema.is(Schema.Struct({ text: Schema.String }));

function readFailure(status: number | null) {
  switch (status) {
    case null:
      return { kind: "offline" } as const;
    case 403:
    case 404:
      return { kind: "forbidden" } as const;
    case 429:
    case 503:
      return { kind: "busy" } as const;
    default:
      return { kind: "failed" } as const;
  }
}

function writeFailure(status: number | null, error: unknown): WriteAnswer {
  switch (status) {
    case 400:
      return {
        kind: "refused",
        refusal: {
          kind: "invalid",
          message: hasText(error) ? error.text : "",
        },
      };
    case 412:
      return { kind: "other-version" };
    case 413:
      return { kind: "refused", refusal: { kind: "too-large" } };
    default:
      return readFailure(status);
  }
}
