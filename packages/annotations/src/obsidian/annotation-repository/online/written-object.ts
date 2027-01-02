import type { SaveRequest } from "#core/unsent-annotation/answers.ts";
import type {
  UnitFields,
  UnsentAnnotation,
} from "#core/unsent-annotation/model.ts";

import { itemKeyOf } from "@zotlit/plugin-services/core/zotero-writes/item-key.ts";
import type { AnnotationCreate, ItemChange } from "@zotlit/zotero-api";

import { tagsOf } from "./units.ts";

import { markOf } from "#core/unsent-annotation/mark.ts";
import { copyOf, isTag, unitsOf } from "#core/unsent-annotation/model.ts";

export const writtenObject = (
  record: UnsentAnnotation,
  request: SaveRequest,
): AnnotationCreate | ItemChange =>
  request.kind === "create"
    ? createPayload(record, request.fields)
    : changePayload(record, request);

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
): ItemChange {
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
