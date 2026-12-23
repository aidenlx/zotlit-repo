import type {
  ServerCopy,
  Unit,
  UnitFields,
} from "#core/unsent-annotation/model.ts";
import type { AnnotationRecord } from "#obsidian/annotation-repository/core/model.ts";
import type { AnnotationTag } from "#obsidian/annotation-repository/write.ts";
import { Option, Schema } from "effect";

import { regex } from "@zotlit/config/regex";
import type { Annotation, AnnotationPosition } from "@zotlit/db";
import { parseAnnotationPosition } from "@zotlit/db";
import type { ItemData } from "@zotlit/zotero-api";

import { isTag, unitsOf, valueOf } from "#core/unsent-annotation/model.ts";
import { templateTags } from "#obsidian/annotation-repository/core/model.ts";
import { storedPosition } from "#obsidian/annotation-repository/reconcile.ts";
import {
  annotationTags,
  wireColor,
} from "#obsidian/annotation-repository/write.ts";

export interface Mark {
  readonly position: string;
  readonly sortIndex: string;
  readonly pageLabel: string;
  readonly text: string;
}

// Zotero removes this character from each text, so no part holds it.
const BETWEEN_PARTS = "\0";

export const markUnit = ({ position, sortIndex, pageLabel, text }: Mark) =>
  [position, sortIndex, pageLabel, text].join(BETWEEN_PARTS);

export function markOf({ mark }: UnitFields): Mark {
  const [position = "", sortIndex = "", pageLabel = "", text = ""] = (
    mark ?? ""
  ).split(BETWEEN_PARTS);
  return { position, sortIndex, pageLabel, text };
}

const readPosition = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);

export const positionOf = ({ position }: Mark, contentType: string) =>
  parseAnnotationPosition(
    Option.getOrElse(readPosition(position), () => ({})),
    contentType,
  );

export const tagUnit = (name: string): Unit => `tag:${name}`;

const TAG = "tag:";

export const tagsOf = (fields: UnitFields): AnnotationTag[] =>
  unitsOf(fields).flatMap((unit) => {
    const type = valueOf(fields, unit);
    return isTag(unit) && type !== null
      ? [{ name: unit.slice(TAG.length), type: Number(type) }]
      : [];
  });

export function annotationUnits(annotation: {
  readonly mark: Mark;
  readonly color: string | null;
  readonly comment: string | null;
  readonly tags: readonly AnnotationTag[];
}): UnitFields {
  const { mark, color, comment, tags } = annotation;
  return {
    mark: markUnit(mark),
    color: color ? wireColor(color) : null,
    comment: comment || null,
    ...Object.fromEntries(
      tags.map(({ name, type }) => [tagUnit(name), String(type)]),
    ),
  };
}

const positionText = (
  position: AnnotationPosition,
  raw: Annotation["position"],
): string => storedPosition(position) ?? JSON.stringify(raw);

export function itemCopy({
  version,
  data,
}: {
  readonly version: number;
  readonly data: ItemData;
}): ServerCopy {
  const raw = Option.getOrElse(
    readPosition(data.annotationPosition ?? ""),
    () => ({}),
  );
  return {
    version,
    trashed: data.deleted === true || data.deleted === 1,
    fields: annotationUnits({
      mark: {
        position: positionText(
          parseAnnotationPosition(raw, "application/pdf"),
          raw,
        ),
        sortIndex: data.annotationSortIndex ?? "",
        pageLabel: data.annotationPageLabel ?? "",
        text: data.annotationText ?? "",
      },
      color: data.annotationColor ?? null,
      comment: data.annotationComment ?? null,
      tags: (data.tags ?? []).map(({ tag, type = 0 }) => ({ name: tag, type })),
    }),
  };
}

export const rowUnits = (
  row: Pick<Annotation, "position">,
  record: AnnotationRecord,
): UnitFields =>
  annotationUnits({
    mark: {
      position: positionText(record.position, row.position),
      sortIndex: record.sortIndex,
      pageLabel: record.pageLabel ?? "",
      text: record.text ?? "",
    },
    color: record.color,
    comment: record.comment,
    tags: annotationTags(record),
  });

export function drawnRecord(
  base: AnnotationRecord,
  fields: UnitFields,
  contentType: string,
): AnnotationRecord {
  const mark = markOf(fields);
  const tagDetails = tagsOf(fields);
  return {
    ...base,
    color: valueOf(fields, "color"),
    comment: valueOf(fields, "comment"),
    text: mark.text || null,
    pageLabel: mark.pageLabel || null,
    sortIndex: mark.sortIndex,
    position: positionOf(mark, contentType),
    tags: tagDetails.map(({ name }) => name),
    tagDetails,
    ...(base.templateMetadata && {
      templateMetadata: {
        ...base.templateMetadata,
        tags: templateTags(tagDetails),
      },
    }),
  };
}

// The Zotero server removes these characters from each text that it stores.
const REMOVED_BY_ZOTERO = regex("[\\u0000-\\u0008\\u000b-\\u001f\\u007f]", "g");
const QUOTE_CHARACTERS = 7500;
const TAG_CHARACTERS = 255;
const PAGE_LABEL_BYTES = 50;

export type AcceptedText = "quote" | "comment" | "tag" | "pageLabel";

export function acceptedText(
  kind: AcceptedText,
  text: string,
): { readonly text: string; readonly cut: boolean } {
  const clean = text.replaceAll(REMOVED_BY_ZOTERO, "");
  const whole = kind === "tag" ? clean.trim() : clean;
  const stored = whole.slice(0, acceptedLength(kind, whole));
  return { text: stored, cut: stored.length < whole.length };
}

function acceptedLength(kind: AcceptedText, text: string): number {
  switch (kind) {
    case "comment":
      return text.length;
    case "pageLabel":
      return new TextEncoder().encodeInto(
        text,
        new Uint8Array(PAGE_LABEL_BYTES),
      ).read;
    case "quote":
      return lengthOf(text, QUOTE_CHARACTERS);
    case "tag":
      return lengthOf(text, TAG_CHARACTERS);
  }
}

/** Zotero counts a character outside the Basic Multilingual Plane as one. */
function lengthOf(text: string, characters: number): number {
  if (text.length <= characters) return text.length;
  let length = 0;
  let left = characters;
  for (const character of text) {
    if (left-- === 0) break;
    length += character.length;
  }
  return length;
}
