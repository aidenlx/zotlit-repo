import { linkModeToName } from "@zotlit/db/domain";
import type {
  AttachmentScanRow,
  ScanRow,
  HydratedAttachment,
} from "@zotlit/db/item-query";

import type { QueryAnnotation } from "./annotation-fields.ts";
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
import { definitionFilter, recordField } from "./record-field.ts";
import { annotationVocabulary } from "./record-vocabularies.ts";
import { itemVocabulary } from "./record-vocabularies.ts";
import type { ProjectionValue } from "./request.ts";
import { LONG_FORMS } from "./short-forms.ts";
import type { WorkMeter } from "./work-budget.ts";

type FieldDefinition = ItemFieldDefinition<QueryAttachment, AttachmentNeeds>;

export interface QueryAttachment {
  readonly annotations?: readonly QueryAnnotation[];
  readonly scan: AttachmentScanRow<ScanRow | null>;
  readonly attachment: HydratedAttachment;
  readonly parent?: QueryItem;
  readonly groupID: number | null;
  readonly file: { readonly path: string | null; readonly exists: boolean };
}

export const DEFAULT_ATTACHMENT_FIELDS = [
  "title",
  "contentType",
  "linkMode",
  "path",
  "exists",
  "item.title",
  "item.citationKey",
] as const;
const string: ValueShape = { kind: "scalar", type: "string" };
const boolean: ValueShape = { kind: "scalar", type: "boolean" };
const DETAILS: AttachmentNeeds = { details: true };
const field = (
  shape: ValueShape,
  needs: AttachmentNeeds,
  read: (item: QueryAttachment, work?: WorkMeter) => ProjectionValue,
): FieldDefinition => ({
  shape,
  needs: () => needs,
  read,
  ...(shape.kind === "scalar" || shape.kind === "list"
    ? {
        filter: {
          type: shape.kind === "list" ? ("list" as const) : shape.type,
          read: (item: QueryAttachment, work?: WorkMeter) =>
            read(item, work) as FilterValue,
        },
      }
    : {}),
});

export const ATTACHMENT_FIELDS = new Map<string, FieldDefinition>([
  [
    "annotations",
    recordField({
      vocabulary: () => annotationVocabulary(),
      list: true,
      rows: (item) => item.annotations ?? [],
      needs: (annotations) => ({ annotations }),
    }),
  ],
  ["library", libraryField],
  ["indexedKey", indexedKeyField],
  ["key", keyField],
  [
    "title",
    field(string, DETAILS, (item) =>
      item.attachment.details?.title == null
        ? null
        : String(item.attachment.details.title),
    ),
  ],
  [
    "contentType",
    field(
      string,
      DETAILS,
      (item) => item.attachment.details?.contentType ?? null,
    ),
  ],
  [
    "fileType",
    {
      ...field(string, DETAILS, (item) => {
        const details = item.attachment.details;
        if (details?.linkMode === 3) return "web";
        switch (details?.contentType) {
          case "application/pdf":
            return "pdf";
          case "application/epub+zip":
            return "epub";
          case "text/html":
          case "application/xhtml+xml":
            return "web";
          default:
            return "other";
        }
      }),
      valueForms: ["pdf", "epub", "web", "other"],
    },
  ],
  [
    "linkMode",
    {
      ...field(string, DETAILS, (item) =>
        item.attachment.details?.linkMode == null
          ? null
          : linkModeToName(item.attachment.details.linkMode),
      ),
      valueForms: [
        "imported_file",
        "imported_url",
        "linked_file",
        "linked_url",
      ],
    },
  ],
  ["path", field(string, { file: true }, (item) => item.file.path)],
  ["exists", field(boolean, { file: true }, (item) => item.file.exists)],
  [
    "url",
    field(string, DETAILS, (item) => {
      const details = item.attachment.details;
      return details &&
        (details.linkMode === 1 || details.linkMode === 3) &&
        details.url !== null
        ? String(details.url)
        : null;
    }),
  ],
  [
    "tags",
    field({ kind: "list", element: string }, { tags: true }, (item, work) =>
      sortedField(item.attachment.tags ?? [], work),
    ),
  ],
  ...(["dateAdded", "dateModified", "lastRead"] as const).map(
    (name) =>
      [
        name,
        field(string, {}, (item) =>
          item.scan[name] === null
            ? null
            : Temporal.Instant.fromEpochMilliseconds(item.scan[name]),
        ),
      ] as const,
  ),
]);

export const ATTACHMENT_ITEM = liftParentRecord({
  name: "item",
  vocabulary: () => itemVocabulary(),
  read: (row: QueryAttachment) => row.parent,
  identity: (row: QueryAttachment) =>
    row.scan.parent && {
      scan: row.scan.parent,
      groupID: row.groupID,
    },
  needs: (item: readonly FieldNeeds[]): AttachmentNeeds => ({ item }),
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
export const ATTACHMENT_PARENTS = [ATTACHMENT_ITEM];

export function attachmentFieldDefinition(
  name: string,
): FieldDefinition | undefined {
  return (
    ATTACHMENT_FIELDS.get(name) ??
    ATTACHMENT_PARENTS.map((parent) => parent.definition(name)).find(
      (field) => field !== undefined,
    )
  );
}

for (const name of ["dateAdded", "dateModified", "lastRead"] as const) {
  const definition = ATTACHMENT_FIELDS.get(name)!;
  ATTACHMENT_FIELDS.set(name, {
    ...definition,
    filter: {
      type: "date",
      read: (item, work) => scanDate(item.scan[name], work),
    },
    sortKey: (item) => item.scan[name],
  });
}
for (const name of ["title", "contentType", "fileType", "linkMode"]) {
  const definition = ATTACHMENT_FIELDS.get(name)!;
  ATTACHMENT_FIELDS.set(name, {
    ...definition,
    sortKey: (item) => definition.read(item) as string | number | null,
  });
}

export const ATTACHMENT_SORT_FIELDS = parentSortFields(
  [
    "indexedKey",
    "key",
    "dateAdded",
    "dateModified",
    "lastRead",
    "title",
    "contentType",
    "fileType",
    "linkMode",
  ],
  ATTACHMENT_PARENTS,
);

export function attachmentSortableField(
  name: string,
): SortableField<QueryAttachment, AttachmentNeeds> | undefined {
  const parent = ATTACHMENT_PARENTS.map((parent) => parent.sortable(name)).find(
    (field) => field !== undefined,
  );
  if (parent) return parent;
  const definition = ATTACHMENT_FIELDS.get(name);
  return definition?.sortKey
    ? { needs: definition.needs([]), key: definition.sortKey }
    : undefined;
}

export const attachmentFilterRegistry: FilterRegistry<
  QueryAttachment,
  AttachmentNeeds
> = {
  prefix: ATTACHMENT_ITEM.name,
  longForms: LONG_FORMS.attachments,
  field(name) {
    return (
      definitionFilter(ATTACHMENT_FIELDS.get(name)) ??
      ATTACHMENT_PARENTS.map((parent) => parent.filter(name)).find(
        (field) => field !== undefined,
      )
    );
  },
  custom: ATTACHMENT_ITEM.custom,
};
