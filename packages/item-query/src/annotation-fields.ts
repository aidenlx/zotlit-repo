import {
  annotationColorToName,
  annotationColorsForName,
  annotationHasCacheImage,
  annotationTypeToName,
} from "@zotlit/db/domain";
import type {
  AnnotationScanRow,
  ScanRow,
  HydratedAnnotation,
} from "@zotlit/db/item-query";

import type { AnnotationNeeds } from "./annotation-hydration.ts";
import {
  annotationPageIndex,
  ANNOTATION_POSITION_SHAPE,
  readAnnotationPosition,
} from "./annotation-position.ts";
import type { QueryAttachment } from "./attachment-fields.ts";
import type { AttachmentNeeds } from "./attachment-hydration.ts";
import type { SortableField } from "./dataset.ts";
import { sortedField, scanDate } from "./field-read.ts";
import type {
  FieldDefinition as ItemFieldDefinition,
  QueryItem,
  FieldNeeds,
  ValueShape,
} from "./fields.ts";
import { ACTIVITY_FIELDS, BUILT_IN_NAMES } from "./fields.ts";
import type { FilterRegistry } from "./filter-plan.ts";
import type { FilterValue } from "./filter-values.ts";
import { keyField, indexedKeyField } from "./key-fields.ts";
import { libraryField } from "./library-field.ts";
import { liftParentRecord, parentSortFields } from "./parent-records.ts";
import { definitionFilter } from "./record-field.ts";
import { attachmentVocabulary } from "./record-vocabularies.ts";
import { itemVocabulary } from "./record-vocabularies.ts";
import type { ProjectionValue } from "./request.ts";
import { LONG_FORMS } from "./short-forms.ts";
import type { WorkMeter } from "./work-budget.ts";
import { WORK_UNITS } from "./work-budget.ts";

type FieldDefinition = ItemFieldDefinition<QueryAnnotation, AnnotationNeeds>;

export interface QueryAnnotation {
  readonly scan: AnnotationScanRow<ScanRow | null>;
  readonly annotation: HydratedAnnotation;
  readonly parent?: QueryItem;
  readonly groupID: number | null;
  readonly attachmentRecord?: QueryAttachment;
}

export const DEFAULT_ANNOTATION_FIELDS = [
  "type",
  "text",
  "comment",
  "color",
  "colorName",
  "pageLabel",
  "pageIndex",
  "tags",
  "dateAdded",
  "dateModified",
  "hasExcerptImage",
  "attachment",
  "item.title",
  "item.citationKey",
] as const;
const string: ValueShape = { kind: "scalar", type: "string" };
const number: ValueShape = { kind: "scalar", type: "number" };
const boolean: ValueShape = { kind: "scalar", type: "boolean" };
const DETAILS: AnnotationNeeds = { details: true };
const field = (
  shape: ValueShape,
  needs: AnnotationNeeds,
  read: (item: QueryAnnotation, work?: WorkMeter) => ProjectionValue,
): FieldDefinition => ({
  shape,
  needs: () => needs,
  read,
  ...(shape.kind === "scalar" || shape.kind === "list"
    ? {
        filter: {
          type: shape.kind === "list" ? ("list" as const) : shape.type,
          read: (item: QueryAnnotation, work?: WorkMeter) =>
            read(item, work) as FilterValue,
        },
      }
    : {}),
});

export const ANNOTATION_FIELDS = new Map<string, FieldDefinition>([
  ["library", libraryField],
  ["indexedKey", indexedKeyField],
  ["key", keyField],
  [
    "position",
    field(ANNOTATION_POSITION_SHAPE, DETAILS, ({ annotation: { details } }) =>
      details ? (readAnnotationPosition(details) as ProjectionValue) : null,
    ),
  ],
  [
    "type",
    field(string, DETAILS, ({ annotation: { details } }) =>
      details ? annotationTypeToName(details.type) : null,
    ),
  ],
  ...(["text", "comment", "color", "pageLabel", "authorName"] as const).map(
    (name) =>
      [
        name,
        field(
          string,
          DETAILS,
          (item) => item.annotation.details?.[name] ?? null,
        ),
      ] as const,
  ),
  [
    "colorName",
    field(string, DETAILS, ({ annotation: { details } }, work) => {
      if (!details?.color) return null;
      work?.charge(WORK_UNITS.call + details.color.length * 4);
      return annotationColorToName(details.color);
    }),
  ],
  [
    "pageIndex",
    field(number, DETAILS, ({ annotation: { details } }, work) => {
      if (!details) return null;
      work?.charge(
        WORK_UNITS.parsePosition +
          details.position.length * WORK_UNITS.positionUnit,
      );
      return annotationPageIndex(details);
    }),
  ],
  [
    "tags",
    field({ kind: "list", element: string }, { tags: true }, (item, work) =>
      sortedField(item.annotation.tags ?? [], work),
    ),
  ],
  ["sortIndex", field(string, {}, (item) => item.scan.sortIndex)],
  [
    "dateAdded",
    field(string, {}, (item) =>
      item.scan.dateAdded === null
        ? null
        : Temporal.Instant.fromEpochMilliseconds(item.scan.dateAdded),
    ),
  ],
  [
    "dateModified",
    field(string, {}, (item) =>
      item.scan.dateModified === null
        ? null
        : Temporal.Instant.fromEpochMilliseconds(item.scan.dateModified),
    ),
  ],
  [
    "hasExcerptImage",
    field(boolean, DETAILS, ({ annotation: { details } }) =>
      details ? annotationHasCacheImage(details.type) : null,
    ),
  ],
]);

export const ANNOTATION_ITEM = liftParentRecord({
  name: "item",
  vocabulary: () => itemVocabulary(),
  read: (row: QueryAnnotation) => row.parent,
  identity: (row: QueryAnnotation) =>
    row.scan.parent && {
      scan: row.scan.parent,
      groupID: row.groupID,
    },
  needs: (item: readonly FieldNeeds[]): AnnotationNeeds => ({ item }),
  candidates: "all",
  sortable: [
    "indexedKey",
    "key",
    "title",
    "date",
    "dateModified",
    "firstAuthor",
  ],
  listed: () => BUILT_IN_NAMES.filter((name) => !ACTIVITY_FIELDS.has(name)),
  syntax: "fields",
});
const attachmentParent = liftParentRecord({
  name: "attachment",
  vocabulary: () => attachmentVocabulary(),
  read: (row: QueryAnnotation) => row.attachmentRecord,
  identity: (row: QueryAnnotation) => ({
    scan: { key: row.scan.attachmentKey },
    groupID: row.groupID,
  }),
  needs: (attachment: readonly AttachmentNeeds[]): AnnotationNeeds => ({
    attachment,
  }),
  candidates: ["indexedKey", "key", "tags"],
  sortable: [
    "indexedKey",
    "key",
    "dateAdded",
    "dateModified",
    "title",
    "contentType",
    "fileType",
    "linkMode",
  ],
  listed: [
    "indexedKey",
    "title",
    "contentType",
    "linkMode",
    "path",
    "exists",
    "key",
    "fileType",
    "url",
    "tags",
    "dateAdded",
    "dateModified",
  ],
  syntax: "record",
});
export const ANNOTATION_PARENTS = [attachmentParent, ANNOTATION_ITEM];

export function annotationFieldDefinition(
  name: string,
): FieldDefinition | undefined {
  return (
    ANNOTATION_FIELDS.get(name) ??
    ANNOTATION_PARENTS.map((parent) => parent.definition(name)).find(
      (field) => field !== undefined,
    )
  );
}

for (const name of ["dateAdded", "dateModified"] as const) {
  const definition = ANNOTATION_FIELDS.get(name)!;
  ANNOTATION_FIELDS.set(name, {
    ...definition,
    filter: {
      type: "date",
      read: (item, work) => scanDate(item.scan[name], work),
    },
    sortKey: (item) => item.scan[name],
  });
}
for (const name of ["type", "color", "pageIndex", "sortIndex"]) {
  const definition = ANNOTATION_FIELDS.get(name)!;
  ANNOTATION_FIELDS.set(name, {
    ...definition,
    sortKey: (item) => definition.read(item) as string | number | null,
  });
}

export const ANNOTATION_SORT_FIELDS = parentSortFields(
  [
    "indexedKey",
    "key",
    "dateAdded",
    "dateModified",
    "type",
    "color",
    "pageIndex",
    "sortIndex",
  ],
  ANNOTATION_PARENTS,
);

export function annotationSortableField(
  name: string,
): SortableField<QueryAnnotation, AnnotationNeeds> | undefined {
  const parent = ANNOTATION_PARENTS.map((parent) => parent.sortable(name)).find(
    (field) => field !== undefined,
  );
  if (parent) return parent;
  const definition = ANNOTATION_FIELDS.get(name);
  return definition?.sortKey
    ? { needs: definition.needs([]), key: definition.sortKey }
    : undefined;
}

export const annotationFilterRegistry: FilterRegistry<
  QueryAnnotation,
  AnnotationNeeds
> = {
  prefix: ANNOTATION_ITEM.name,
  longForms: LONG_FORMS.annotations,
  equalityField: (name, value) =>
    name === "color" && annotationColorsForName(value).length > 0
      ? "colorName"
      : name,
  field(name) {
    return (
      definitionFilter(ANNOTATION_FIELDS.get(name)) ??
      ANNOTATION_PARENTS.map((parent) => parent.filter(name)).find(
        (field) => field !== undefined,
      )
    );
  },
  custom: ANNOTATION_ITEM.custom,
};
