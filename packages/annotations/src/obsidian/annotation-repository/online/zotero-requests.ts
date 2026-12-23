import type { SaveRequest } from "#core/unsent-annotation/answers.ts";
import type {
  Refusal,
  ServerCopy,
  UnitFields,
  UnsentAnnotation,
} from "#core/unsent-annotation/model.ts";
import { Effect, Schema } from "effect";
import { HttpClient } from "effect/http";

import type { WebApiAccess } from "@zotlit/plugin-services/core/attachment-file/zotero-storage.ts";
import type { RetryDelay, RetryResponse } from "@zotlit/shared/retry-delay";
import { decodeRetryResponse } from "@zotlit/shared/retry-delay";
import type { AnnotationChange, AnnotationCreate } from "@zotlit/zotero-api";
import { parseIndexedKey } from "@zotlit/zotero-types/keys";

import { itemCopy, markOf, tagsOf } from "./units.ts";
import type { AnnotationClient } from "./web-api-client.ts";
import { annotationClient } from "./web-api-client.ts";

import { copyOf, isTag, unitsOf } from "#core/unsent-annotation/model.ts";

const TIMEOUT = "60 seconds";

export type ZoteroAnswer =
  | { readonly kind: "item"; readonly item: ServerCopy }
  | { readonly kind: "unchanged" }
  | { readonly kind: "no-item"; readonly libraryVersion: number }
  | { readonly kind: "other-version" }
  | { readonly kind: "forbidden" }
  | { readonly kind: "refused"; readonly refusal: Refusal }
  | { readonly kind: "busy" }
  | { readonly kind: "failed" }
  | { readonly kind: "offline" };

export interface ZoteroReply {
  readonly answer: ZoteroAnswer;
  readonly pause: RetryDelay | undefined;
}

export interface ZoteroRequests {
  read(record: UnsentAnnotation): Effect.Effect<ZoteroReply>;
  save(
    record: UnsentAnnotation,
    request: SaveRequest,
  ): Effect.Effect<ZoteroReply>;
  remove(record: UnsentAnnotation, version: number): Effect.Effect<ZoteroReply>;
}

const libraryOf = ({ attachmentKey, userID }: UnsentAnnotation) => {
  const groupID = parseIndexedKey(attachmentKey)?.groupID ?? null;
  return groupID === null
    ? { libraryType: "users" as const, libraryID: userID }
    : { libraryType: "groups" as const, libraryID: groupID };
};

const itemKeyOf = (indexedKey: string) =>
  parseIndexedKey(indexedKey)?.key ?? indexedKey;

export const makeZoteroRequests = (
  access: WebApiAccess,
  http: HttpClient.HttpClient,
): ZoteroRequests => {
  const ask = <A, E>(
    request: (client: AnnotationClient) => Effect.Effect<A, E>,
    answerOf: (value: A) => ZoteroAnswer,
  ): Effect.Effect<ZoteroReply> =>
    Effect.gen(function* () {
      const seen: { response: RetryResponse | null } = { response: null };
      const client = yield* annotationClient(access, (response) => {
        seen.response = decodeRetryResponse(response);
      });
      const result = yield* request(client).pipe(
        Effect.map((value) => answerOf(value)),
        Effect.timeout(TIMEOUT),
        Effect.tapError((error) =>
          Effect.logDebug("Zotero did not take an annotation request", error),
        ),
        Effect.catch((error) =>
          Effect.succeed(refusalAnswer(seen.response?.status ?? null, error)),
        ),
      );
      const { retryAfterMs, backoffMs } = seen.response ?? {};
      return { answer: result, pause: retryAfterMs ?? backoffMs };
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
        ({ body: [item], headers }) =>
          item
            ? { kind: "item", item: itemCopy(item) }
            : {
                kind: "no-item",
                libraryVersion: headers["last-modified-version"],
              },
      ),
    save: (record, request) =>
      ask(
        ({ webWrite }) =>
          webWrite.writeItems({
            params: libraryOf(record),
            payload: [
              request.version === 0
                ? createPayload(record, request.fields)
                : changePayload(record, request),
            ],
          }),
        ({ body: { successful, failed } }) => {
          if (successful[0])
            return { kind: "item", item: itemCopy(successful[0]) };
          return failed[0] ? objectRefusal(failed[0]) : { kind: "unchanged" };
        },
      ),
    remove: (record, version) =>
      ask(
        ({ webWrite }) =>
          webWrite.deleteItem({
            params: { ...libraryOf(record), itemKey: itemKeyOf(record.key) },
            headers: { "if-unmodified-since-version": version },
          }),
        ({ headers }) => ({
          kind: "no-item",
          libraryVersion: headers["last-modified-version"],
        }),
      ),
  };
};

const hasText = Schema.is(Schema.Struct({ text: Schema.String }));

function refusalAnswer(status: number | null, error: unknown): ZoteroAnswer {
  switch (status) {
    case null:
      return { kind: "offline" };
    case 400:
      return {
        kind: "refused",
        refusal: {
          kind: "invalid",
          message: hasText(error) ? error.text : "",
        },
      };
    case 403:
    case 404:
      return { kind: "forbidden" };
    case 412:
      return { kind: "other-version" };
    case 413:
      return { kind: "refused", refusal: { kind: "too-large" } };
    case 429:
    case 503:
      return { kind: "busy" };
    default:
      return { kind: "failed" };
  }
}

function objectRefusal({
  code,
  message,
}: {
  readonly code: number;
  readonly message: string;
}): ZoteroAnswer {
  switch (code) {
    case 403:
      return { kind: "refused", refusal: { kind: "library-read-only" } };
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
  { version, fromTrash, fields }: SaveRequest,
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
