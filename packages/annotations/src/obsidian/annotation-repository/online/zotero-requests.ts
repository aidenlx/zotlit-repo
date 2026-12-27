import type {
  ReadAnswer,
  SaveRequest,
  WriteAnswer,
} from "#core/unsent-annotation/answers.ts";
import type {
  UnitFields,
  UnsentAnnotation,
} from "#core/unsent-annotation/model.ts";
import { Effect, Schema } from "effect";
import { HttpClient } from "effect/http";

import type { WebApiAccess } from "@zotlit/plugin-services/core/attachment-file/zotero-storage.ts";
import type { RetryResponse } from "@zotlit/shared/retry-delay";
import { decodeRetryResponse } from "@zotlit/shared/retry-delay";
import type { AnnotationChange, AnnotationCreate } from "@zotlit/zotero-api";
import { parseIndexedKey } from "@zotlit/zotero-types/keys";

import { itemCopy, tagsOf } from "./units.ts";
import type { AnnotationClient } from "./web-api-client.ts";
import { annotationClient } from "./web-api-client.ts";

import { markOf } from "#core/unsent-annotation/mark.ts";
import { copyOf, isTag, unitsOf } from "#core/unsent-annotation/model.ts";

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

const itemKeyOf = (indexedKey: string) =>
  parseIndexedKey(indexedKey)?.key ?? indexedKey;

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
            payload: [
              request.kind === "create"
                ? createPayload(record, request.fields)
                : changePayload(record, request),
            ],
          }),
        ({ body: { successful, failed } }): WriteAnswer => {
          if (successful[0])
            return { kind: "item", item: itemCopy(successful[0]) };
          return failed[0] ? objectRefusal(failed[0]) : { kind: "unchanged" };
        },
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

function objectRefusal({
  code,
  message,
}: {
  readonly code: number;
  readonly message: string;
}): WriteAnswer {
  switch (code) {
    case 403:
      return { kind: "forbidden" };
    case 404:
    case 412:
      return { kind: "other-version" };
    case 409:
      return { kind: "refused", refusal: { kind: "pdf-not-in-zotero" } };
    case 413:
      return { kind: "refused", refusal: { kind: "too-large" } };
    default:
      return code < 500
        ? {
            kind: "refused",
            refusal: { kind: "invalid", message: withoutEntities(message) },
          }
        : { kind: "failed" };
  }
}

const ENTITIES = {
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&amp;": "&",
};
/** Zotero escapes the message of an object for HTML. */
const withoutEntities = (message: string) =>
  message.replaceAll(
    /&(?:lt|gt|quot|amp);/g,
    (entity) => ENTITIES[entity as keyof typeof ENTITIES],
  );

const wireTags = (fields: UnitFields) =>
  tagsOf(fields).map(({ name, type }) => ({ tag: name, type }));

const quoteOf = ({ type }: UnsentAnnotation, text: string) =>
  type === "highlight" || type === "underline" ? { annotationText: text } : {};

function createPayload(
  record: UnsentAnnotation,
  fields: UnitFields,
): AnnotationCreate {
  const { position, sortIndex, pageLabel, text } = markOf(fields);
  return {
    key: itemKeyOf(record.key),
    version: 0,
    itemType: "annotation",
    parentItem: itemKeyOf(record.attachmentKey),
    annotationType: record.type as AnnotationCreate["annotationType"],
    ...quoteOf(record, text),
    annotationComment: fields.comment ?? "",
    annotationColor: fields.color ?? "",
    annotationPageLabel: pageLabel,
    annotationSortIndex: sortIndex,
    annotationPosition: position,
    tags: wireTags(fields),
  };
}

function changePayload(
  record: UnsentAnnotation,
  { version, fromTrash, fields }: Extract<SaveRequest, { kind: "change" }>,
): AnnotationChange {
  const { position, sortIndex, text } = markOf(fields);
  return {
    key: itemKeyOf(record.key),
    version,
    ...("mark" in fields && {
      annotationPosition: position,
      annotationSortIndex: sortIndex,
      ...quoteOf(record, text),
    }),
    ...("comment" in fields && { annotationComment: fields.comment ?? "" }),
    ...("color" in fields && { annotationColor: fields.color ?? "" }),
    ...(unitsOf(fields).some(isTag) && {
      tags: wireTags({ ...copyOf(record)?.fields, ...fields }),
    }),
    ...(fromTrash && { deleted: 0 }),
  };
}
