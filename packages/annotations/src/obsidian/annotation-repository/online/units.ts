import type { AnnotationValue } from "#core/annotation-repository/write-state.ts";
import type { Mark } from "#core/unsent-annotation/mark.ts";
import type {
  ServerCopy,
  Target,
  Unit,
  UnitFields,
} from "#core/unsent-annotation/model.ts";
import type { AnnotationRecord } from "#obsidian/annotation-repository/core/model.ts";
import type { AnnotationTag } from "#obsidian/annotation-repository/write.ts";
import { Option, Schema } from "effect";

import type { Annotation, AnnotationPosition } from "@zotlit/db";
import { parseAnnotationPosition } from "@zotlit/db";
import type { ItemData } from "@zotlit/zotero-api";

import { markOf, markUnit } from "#core/unsent-annotation/mark.ts";
import {
  isTag,
  tagNameOf,
  unitsOf,
  valueOf,
} from "#core/unsent-annotation/model.ts";
import {
  isZoteroOrg,
  LONGEST,
  storedForm,
} from "#core/unsent-annotation/stored-form.ts";
import { templateTags } from "#obsidian/annotation-repository/core/model.ts";
import { storedPosition } from "#obsidian/annotation-repository/reconcile.ts";
import {
  annotationTags,
  wireColor,
} from "#obsidian/annotation-repository/write.ts";

const readPosition = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);

export const positionOf = ({ position }: Mark, contentType: string) =>
  parseAnnotationPosition(
    Option.getOrElse(readPosition(position), () => ({})),
    contentType,
  );

export const tagUnit = (name: string): Unit => `tag:${name}`;

export const tagsOf = (fields: UnitFields): AnnotationTag[] =>
  unitsOf(fields).flatMap((unit) => {
    const type = valueOf(fields, unit);
    return isTag(unit) && type !== null
      ? [{ name: tagNameOf(unit), type: Number(type) }]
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

export function annotationValue(
  fields: UnitFields,
  contentType: string,
): AnnotationValue {
  const mark = markOf(fields);
  return {
    color: valueOf(fields, "color"),
    comment: valueOf(fields, "comment"),
    text: mark.text || null,
    pageLabel: mark.pageLabel || null,
    position: positionOf(mark, contentType),
    tags: tagsOf(fields).map(({ name }) => name),
  };
}

export function drawnRecord(
  base: AnnotationRecord,
  fields: UnitFields,
  contentType: string,
): AnnotationRecord {
  const tagDetails = tagsOf(fields);
  return {
    ...base,
    ...annotationValue(fields, contentType),
    sortIndex: markOf(fields).sortIndex,
    tagDetails,
    ...(base.templateMetadata && {
      templateMetadata: {
        ...base.templateMetadata,
        tags: templateTags(tagDetails),
      },
    }),
  };
}

const PAGE_LABEL_BYTES = 50;

export function cutPdfText(
  target: Target,
  kind: "quote" | "pageLabel",
  text: string,
): { readonly text: string; readonly cut: boolean } {
  const whole = storedForm(target, "text", text) ?? "";
  if (!isZoteroOrg(target)) return { text: whole, cut: false };
  const fitted =
    kind === "quote"
      ? Array.from(whole).slice(0, LONGEST.text).join("")
      : whole.slice(
          0,
          new TextEncoder().encodeInto(whole, new Uint8Array(PAGE_LABEL_BYTES))
            .read,
        );
  return { text: fitted, cut: fitted.length < whole.length };
}
