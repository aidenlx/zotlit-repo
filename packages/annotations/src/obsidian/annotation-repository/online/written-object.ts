import type {
  SaveRequest,
  WriteAnswer,
} from "#core/unsent-annotation/answers.ts";
import type {
  UnitFields,
  UnsentAnnotation,
} from "#core/unsent-annotation/model.ts";

import type {
  AnnotationChange,
  AnnotationCreate,
  WriteResult,
} from "@zotlit/zotero-api";
import { parseIndexedKey } from "@zotlit/zotero-types/keys";

import { itemCopy, tagsOf } from "./units.ts";

import { markOf } from "#core/unsent-annotation/mark.ts";
import { copyOf, isTag, unitsOf } from "#core/unsent-annotation/model.ts";

export const itemKeyOf = (indexedKey: string) =>
  parseIndexedKey(indexedKey)?.key ?? indexedKey;

export const writtenObject = (
  record: UnsentAnnotation,
  request: SaveRequest,
): AnnotationCreate | AnnotationChange =>
  request.kind === "create"
    ? createPayload(record, request.fields)
    : changePayload(record, request);

export function writtenAnswer({
  successful,
  failed,
}: typeof WriteResult.Type): WriteAnswer {
  if (successful[0]) return { kind: "item", item: itemCopy(successful[0]) };
  return failed[0] ? objectRefusal(failed[0]) : { kind: "unchanged" };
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
/** zotero.org escapes the message of an object for HTML. */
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
