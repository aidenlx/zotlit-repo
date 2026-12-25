import type { ItemDate } from "@zotlit/db";
import {
  creatorFieldModeToName,
  creatorTypePriority,
  parseItemDate,
  parseOriginalDate,
  tagTypeToName,
} from "@zotlit/db/domain";
import type {
  ActivitySignals,
  AnnotationColors,
  ChildRelation,
  HydratedCreator,
  HydratedItem,
  HydrateRelation,
  ScanRow,
} from "@zotlit/db/item-query";
import { FIELD_ALIASES, ZOTERO_DATE_FIELDS } from "@zotlit/zotero-types";
import { FIELD_LABELS } from "@zotlit/zotero-types/field-labels";

import { colorsOf } from "./annotation-colors.ts";
import type { QueryAnnotation } from "./annotation-fields.ts";
import type { AnnotationNeeds } from "./annotation-hydration.ts";
import type { QueryAttachment } from "./attachment-fields.ts";
import type { AttachmentNeeds } from "./attachment-hydration.ts";
import { compareStrings } from "./collation.ts";
import { sortedField, scanDate } from "./field-read.ts";
import {
  datePart,
  dayKey,
  fromAccessDate,
  fromItemDate,
} from "./filter-dates.ts";
import type { FilterNode, FilterRegistry } from "./filter-plan.ts";
import type { FilterValue, FilterValueType } from "./filter-values.ts";
import { isQueryRecord } from "./filter-values.ts";
import { keyField, indexedKeyField } from "./key-fields.ts";
import { libraryField } from "./library-field.ts";
import type { QueryNote } from "./note-fields.ts";
import type { NoteNeeds } from "./note-hydration.ts";
import type { PathSegment } from "./projection-path.ts";
import type { QueryClock } from "./query-clock.ts";
import type { FilterNavigation, RecordVocabulary } from "./record-field.ts";
import { recordField } from "./record-field.ts";
import { definitionFilter } from "./record-field.ts";
import { annotationVocabulary } from "./record-vocabularies.ts";
import { attachmentVocabulary } from "./record-vocabularies.ts";
import { noteVocabulary } from "./record-vocabularies.ts";
import type { ProjectionValue } from "./request.ts";
import { LONG_FORMS } from "./short-forms.ts";
import type { ProjectionJson } from "./value-text.ts";
import type { WorkMeter } from "./work-budget.ts";
import { WORK_UNITS } from "./work-budget.ts";

export interface QueryItem {
  readonly scan: ScanRow;
  readonly lastUse?: number;
  readonly citingPapers?: number;
  readonly groupID: number | null;
  readonly hydrated: HydratedItem;
  readonly activity?: ActivitySignals;
  readonly nonEmpty?: ReadonlyMap<ChildRelation, ReadonlySet<number>>;
  readonly withColors?: ReadonlyMap<AnnotationColors, ReadonlySet<number>>;
  readonly customFieldNames: readonly string[];
  readonly attachments?: readonly QueryAttachment[];
  readonly annotations?: readonly QueryAnnotation[];
  readonly notes?: readonly QueryNote[];
}

export type ScalarType = "string" | "number" | "boolean";

export type ValueShape =
  | {
      readonly kind: "record";
      readonly vocabulary: () => RecordVocabulary<never, unknown>;
    }
  | { readonly kind: "scalar"; readonly type: ScalarType }
  | { readonly kind: "json" }
  | {
      readonly kind: "object";
      readonly keys: Readonly<Record<string, ValueShape>>;
    }
  | { readonly kind: "list"; readonly element: ValueShape }
  | { readonly kind: "custom-fields"; readonly value: ValueShape };

export interface FieldNeeds {
  readonly builtIn?: readonly string[];
  readonly custom?: readonly string[] | "all";
  readonly relations?: readonly HydrateRelation[];
  readonly activity?: true;
  readonly citingPapers?: true;
  readonly nonEmpty?: readonly ChildRelation[];
  readonly withColors?: readonly AnnotationColors[];
  readonly attachments?: readonly AttachmentNeeds[];
  readonly annotations?: readonly AnnotationNeeds[];
  readonly notes?: readonly NoteNeeds[];
}

export type SortKey = string | number | boolean | null;

export interface FieldDefinition<Item = QueryItem, Needs = FieldNeeds> {
  readonly description?: string;
  readonly relation?: () => RecordVocabulary<never, unknown>;
  readonly project?: (
    item: Item,
    rest: readonly PathSegment[],
  ) => ProjectionValue;
  readonly filterNeeds?: Needs;
  readonly navigation?: FilterNavigation<Needs>;
  readonly shape: ValueShape;
  readonly valueForms?: readonly string[];
  readonly needs: (rest: readonly PathSegment[]) => Needs;
  readonly read: (item: Item) => ProjectionValue;
  readonly sortKey?: (item: Item, clock: QueryClock) => SortKey;
  readonly valueSortKey?: (value: ProjectionJson) => SortKey;
  readonly filter?: FilterValueDefinition<Item>;
}

export interface FilterValueDefinition<Item = QueryItem> {
  readonly type: Exclude<FilterValueType, "null">;
  readonly read: (item: Item, work?: WorkMeter) => FilterValue;
}

const STRING: ValueShape = { kind: "scalar", type: "string" };
const NUMBER: ValueShape = { kind: "scalar", type: "number" };

const DATE_SHAPE: ValueShape = {
  kind: "object",
  keys: {
    kind: STRING,
    value: STRING,
    year: NUMBER,
    month: NUMBER,
    day: NUMBER,
    text: STRING,
    raw: STRING,
  },
};

const NO_NEEDS = (): FieldNeeds => ({});

function fromScan(readers: {
  read: (row: ScanRow) => ProjectionValue;
  sortKey: (row: ScanRow) => SortKey;
  filter: FilterValueDefinition;
}): FieldDefinition {
  const { read, sortKey, filter } = readers;
  return {
    shape: STRING,
    needs: NO_NEEDS,
    read: (item) => read(item.scan),
    sortKey: (item) => sortKey(item.scan),
    filter,
  };
}

function scanTimestamp(column: "dateAdded" | "dateModified"): FieldDefinition {
  const instant = (row: ScanRow) => {
    const milliseconds = row[column];
    return milliseconds === null
      ? null
      : Temporal.Instant.fromEpochMilliseconds(milliseconds);
  };
  return fromScan({
    read: instant,
    sortKey: (row) => row[column],
    filter: {
      type: "date",
      read: (item, work) => scanDate(item.scan[column], work),
    },
  });
}

function zoteroField(name: string): FieldDefinition {
  const builtIn = [name];
  const read = (item: QueryItem) => item.hydrated.fields.get(name) ?? null;
  if (name === "accessDate") return accessDateField(builtIn, read);
  if (!isDateField(name)) {
    return {
      shape: STRING,
      needs: () => ({ builtIn }),
      read,
      sortKey: read,
      filter: { type: "string", read },
    };
  }
  const parse =
    (FIELD_ALIASES[name] ?? name) === "originalDate"
      ? parseOriginalDate
      : parseItemDate;
  return {
    shape: DATE_SHAPE,
    needs: () => ({ builtIn }),
    read: (item) => dateValue(parse(read(item))),
    sortKey: (item) => firstDay(dateValue(parse(read(item))) as ProjectionJson),
    valueSortKey: firstDay,
    filter: {
      type: "date",
      read: (item, work) => {
        const raw = read(item);
        if (!raw) return null;
        work?.charge(WORK_UNITS.parseTemporal + raw.length);
        return fromItemDate(parse(raw), work);
      },
    },
  };
}

function accessDateField(
  builtIn: readonly string[],
  read: (item: QueryItem) => string | null,
): FieldDefinition {
  const value = (item: QueryItem, work?: WorkMeter) =>
    fromAccessDate(read(item), work);
  return {
    shape: STRING,
    needs: () => ({ builtIn }),
    read: (item) => {
      const date = value(item);
      if (!date) return null;
      return date.precision === "instant" ? date.instant : date.first;
    },
    sortKey: (item, clock) => {
      const date = value(item);
      return date && datePart(date, "timestamp", clock);
    },
    filter: { type: "date", read: value },
  };
}

function isDateField(name: string): boolean {
  const dateFields: readonly string[] = ZOTERO_DATE_FIELDS;
  return dateFields.includes(name);
}

function dateValue(date: ItemDate | null): ProjectionValue {
  if (!date) return null;
  return {
    kind: date.kind,
    value: date.value,
    year: date.year,
    month: date.month,
    day: date.day,
    text: date.kind === "text" ? date.text : null,
    raw: date.raw,
  };
}

function firstDay(date: ProjectionJson): SortKey {
  if (!isJsonRecord(date) || typeof date.year !== "number") return null;
  return dayKey({
    year: date.year,
    month: typeof date.month === "number" ? date.month : 1,
    day: typeof date.day === "number" ? date.day : 1,
  });
}

function isJsonRecord(
  value: ProjectionJson,
): value is { readonly [key: string]: ProjectionJson } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function projectedSortKey(name: string, value: ProjectionJson): SortKey {
  const definition = FIELDS.get(name);
  if (definition?.valueSortKey) return definition.valueSortKey(value);
  if (value === null || typeof value !== "object") return value;
  return JSON.stringify(value);
}

export const CUSTOM_FIELD_VALUE_SHAPE: ValueShape = STRING;

const customField: FieldDefinition = {
  shape: { kind: "custom-fields", value: CUSTOM_FIELD_VALUE_SHAPE },
  needs: (rest) =>
    typeof rest[0] === "string" ? { custom: [rest[0]] } : { custom: "all" },
  read: (item) =>
    Object.fromEntries(
      item.customFieldNames.map((name) => [
        name,
        item.hydrated.custom.get(name) ?? null,
      ]),
    ),
};

const CREATOR_SHAPE: ValueShape = {
  kind: "object",
  keys: {
    family: STRING,
    given: STRING,
    literal: STRING,
    role: STRING,
    fullName: STRING,
  },
};

function readOnce<T>(
  read: (item: QueryItem, work?: WorkMeter) => readonly T[],
): (item: QueryItem, work?: WorkMeter) => readonly T[] {
  const lists = new WeakMap<QueryItem, readonly T[]>();
  return (item, work) => {
    let list = lists.get(item);
    if (list === undefined) {
      list = read(item, work);
      lists.set(item, list);
    }
    return list;
  };
}

const creatorsField: FieldDefinition = {
  shape: { kind: "list", element: CREATOR_SHAPE },
  needs: () => ({ relations: ["creators"] }),
  read: (item) => (item.hydrated.creators ?? []).map(templateCreator),
  filter: {
    type: "list",
    read: readOnce((item, work) => {
      const creators = item.hydrated.creators ?? [];
      work?.charge(creators.length * WORK_UNITS.listElement);
      return creators.map((creator) => {
        chargeName(creator, work);
        return fullName(creator);
      });
    }),
  },
};

function chargeName(creator: HydratedCreator, work?: WorkMeter) {
  work?.charge(
    WORK_UNITS.call + creator.firstName.length + creator.lastName.length,
  );
}

function isOneFieldName(creator: Pick<HydratedCreator, "fieldMode">): boolean {
  return creatorFieldModeToName(creator.fieldMode) === "nameOnly";
}

export function fullName(
  creator: Pick<HydratedCreator, "firstName" | "lastName" | "fieldMode">,
): string {
  return isOneFieldName(creator)
    ? creator.lastName
    : `${creator.firstName} ${creator.lastName}`.trim();
}

function templateCreator(creator: HydratedCreator): ProjectionValue {
  if (isOneFieldName(creator)) {
    return {
      family: "",
      given: "",
      literal: creator.lastName,
      role: creator.creatorType,
      fullName: fullName(creator),
    };
  }
  return {
    family: creator.lastName,
    given: creator.firstName,
    literal: null,
    role: creator.creatorType,
    fullName: fullName(creator),
  };
}

function firstAuthor(item: QueryItem): HydratedCreator | undefined {
  const creators = item.hydrated.creators ?? [];
  const primaryType =
    creators.find((creator) => creator.primary)?.creatorType ?? null;
  for (const role of creatorTypePriority(primaryType)) {
    const creator = creators.find((creator) => creator.creatorType === role);
    if (creator) return creator;
  }
  return undefined;
}

function creatorSortKey(creator: ProjectionJson): SortKey {
  if (!isJsonRecord(creator)) return null;
  const { family, given, literal } = creator;
  if (typeof literal === "string") return literal;
  if (typeof family !== "string") return null;
  return typeof given === "string" && given !== ""
    ? `${family}, ${given}`
    : family;
}

const CREATOR_NEEDS = (): FieldNeeds => ({ relations: ["creators"] });

export const CREATOR_LINE_SIZE = 3;

const creatorLineField: FieldDefinition = {
  description: `The first ${CREATOR_LINE_SIZE} creators with the role of the first creator, by family name (or one name) and by full name, and the count of creators with that role: enough for "A, B, C et al." without every creator.`,
  shape: {
    kind: "object",
    keys: {
      shortNames: { kind: "list", element: STRING },
      fullNames: { kind: "list", element: STRING },
      count: NUMBER,
    },
  },
  needs: CREATOR_NEEDS,
  read: (item) => {
    const creators = item.hydrated.creators ?? [];
    const role = creators[0]?.creatorType;
    if (role === undefined) return null;
    const line = creators.filter((creator) => creator.creatorType === role);
    const shown = line.slice(0, CREATOR_LINE_SIZE);
    return {
      shortNames: shown.map((creator) => creator.lastName),
      fullNames: shown.map(fullName),
      count: line.length,
    };
  },
};

export interface CreatorLine {
  readonly shortNames: readonly string[];
  readonly fullNames: readonly string[];
  readonly etAl: boolean;
}

const lineNames = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.flatMap((name) =>
        typeof name === "string" && name.trim() !== "" ? [name.trim()] : [],
      )
    : [];

export function creatorLineOf(value: unknown): CreatorLine | null {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return null;
  const line: Record<string, unknown> = { ...value };
  return {
    shortNames: lineNames(line.shortNames),
    fullNames: lineNames(line.fullNames),
    etAl: typeof line.count === "number" && line.count > CREATOR_LINE_SIZE,
  };
}

const firstAuthorField: FieldDefinition = {
  shape: CREATOR_SHAPE,
  needs: CREATOR_NEEDS,
  read: (item) => {
    const creator = firstAuthor(item);
    return creator ? templateCreator(creator) : null;
  },
  sortKey: (item) => {
    const creator = firstAuthor(item);
    return creator
      ? creatorSortKey(templateCreator(creator) as ProjectionJson)
      : null;
  },
  valueSortKey: creatorSortKey,
  filter: {
    type: "record",
    read: (item, work) => {
      work?.charge(
        WORK_UNITS.call +
          (item.hydrated.creators?.length ?? 0) * WORK_UNITS.listElement,
      );
      const creator = firstAuthor(item);
      if (!creator) return null;
      chargeName(creator, work);
      const value = templateCreator(creator) as Record<string, string | null>;
      return {
        type: "record",
        identity: creator,
        read: (name) => value[name] ?? null,
      };
    },
  },
  navigation: {
    names: Object.keys((CREATOR_SHAPE as { keys: object }).keys),
    member: (name) =>
      name in (CREATOR_SHAPE as { keys: object }).keys
        ? {
            filterable: true,
            needs: CREATOR_NEEDS(),
            value: {
              type: "string",
              read: (value) => (isQueryRecord(value) ? value.read(name) : null),
            },
          }
        : undefined,
  },
};

const TAG_SHAPE: ValueShape = {
  kind: "object",
  keys: { name: STRING, type: STRING },
};

const tagsField: FieldDefinition = {
  shape: { kind: "list", element: TAG_SHAPE },
  needs: () => ({ relations: ["tags"] }),
  read: (item) =>
    (item.hydrated.tags ?? [])
      .toSorted((a, b) => compareStrings(a.name, b.name))
      .map((tag) => ({ name: tag.name, type: tagTypeToName(tag.type) })),
  filter: {
    type: "list",
    read: readOnce((item, work) => {
      const tags = item.hydrated.tags ?? [];
      work?.charge(tags.length * WORK_UNITS.listElement);
      return sortedField(
        tags.map((tag) => tag.name),
        work,
      );
    }),
  },
};

function collectionPaths(item: QueryItem, work?: WorkMeter): string[] {
  const collections = item.hydrated.collections ?? [];
  work?.charge(collections.length * WORK_UNITS.listElement);
  const paths = collections.map((path) => {
    if (work) {
      work.charge(path.length * WORK_UNITS.listElement);
      let length = 0;
      for (const part of path) length += part.length + 1;
      work.charge(length);
    }
    return path.join("/");
  });
  return sortedField(paths, work);
}

const collectionsField: FieldDefinition = {
  shape: { kind: "list", element: STRING },
  needs: () => ({ relations: ["collections"] }),
  read: collectionPaths,
  filter: { type: "list", read: readOnce(collectionPaths) },
};

const attachmentsField: FieldDefinition = recordField({
  vocabulary: () => attachmentVocabulary(),
  list: true,
  rows: (item) => item.attachments ?? [],
  needs: (attachments) => ({ attachments }),
});

function lastRead(item: QueryItem): number | null {
  let latest: number | null = null;
  for (const attachment of item.attachments ?? []) {
    const value = attachment.scan.lastRead;
    if (value !== null && (latest === null || value > latest)) latest = value;
  }
  return latest;
}

const lastReadField: FieldDefinition = {
  shape: STRING,
  needs: () => ({ attachments: [{}] }),
  read: (item) => {
    const value = lastRead(item);
    return value === null
      ? null
      : Temporal.Instant.fromEpochMilliseconds(value);
  },
  sortKey: lastRead,
  filter: {
    type: "date",
    read: (item, work) => {
      work?.charge((item.attachments?.length ?? 0) * WORK_UNITS.listElement);
      return scanDate(lastRead(item), work);
    },
  },
};

const LAST_ACTIVITY_SOURCES = [
  "read",
  "note",
  "annotation",
  "added",
  "use",
] as const;

export type LastActivitySource = (typeof LAST_ACTIVITY_SOURCES)[number];

function lastActivity(
  item: QueryItem,
): { readonly at: number; readonly source: LastActivitySource } | null {
  const { read, note, annotation, added } = item.activity ?? NO_ACTIVITY;
  const signals: [number | null, LastActivitySource][] = [
    [read, "read"],
    [note, "note"],
    [annotation, "annotation"],
    [added, "added"],
  ];
  let latest: { at: number; source: LastActivitySource } | null = null;
  for (const [at, source] of signals)
    if (at !== null && (latest === null || at > latest.at))
      latest = { at, source };
  const use = item.lastUse;
  if (use !== undefined && (latest === null || use >= latest.at))
    latest = { at: use, source: "use" };
  return latest;
}

const lastActivityAt = (item: QueryItem): number | null =>
  lastActivity(item)?.at ?? null;

const NO_ACTIVITY: ActivitySignals = {
  added: null,
  read: null,
  note: null,
  annotation: null,
};

const LAST_ACTIVITY_NEEDS = (): FieldNeeds => ({ activity: true });

const lastActivityField: FieldDefinition = {
  description:
    "Newest addition, Attachment read, child note or Annotation edit, or Use. Includes this device's Uses when the plugin supplies them.",
  shape: STRING,
  needs: LAST_ACTIVITY_NEEDS,
  read: (item) => {
    const value = lastActivityAt(item);
    return value === null
      ? null
      : Temporal.Instant.fromEpochMilliseconds(value);
  },
  sortKey: lastActivityAt,
  filter: {
    type: "date",
    read: (item, work) => {
      work?.charge(WORK_UNITS.call);
      return scanDate(lastActivityAt(item), work);
    },
  },
};

const lastActivitySourceField: FieldDefinition = {
  description:
    'The signal that set lastActivity: "read", "note", "annotation", "added", or "use" for a Use on this device.',
  shape: STRING,
  valueForms: LAST_ACTIVITY_SOURCES,
  needs: LAST_ACTIVITY_NEEDS,
  read: (item) => lastActivity(item)?.source ?? null,
  filter: {
    type: "string",
    read: (item, work) => {
      work?.charge(WORK_UNITS.call);
      return lastActivity(item)?.source ?? null;
    },
  },
};

export const CITING_PAPER_COUNT = "citingPaperCount";

const citingPaperCount = (item: QueryItem): number | null =>
  item.citingPapers ?? null;

const citingPaperCountField: FieldDefinition = {
  description:
    "How many papers of the Library Scope cite the paper, as ZotLit found them in the text of the PDFs. The Target Libraries do not change it. Null when it found none.",
  shape: NUMBER,
  needs: () => ({ citingPapers: true }),
  read: citingPaperCount,
  sortKey: citingPaperCount,
  filter: { type: "number", read: citingPaperCount },
};

export const ACTIVITY_FIELDS: ReadonlySet<string> = new Set([
  "lastActivity",
  "lastActivitySource",
]);

const FIELDS: ReadonlyMap<string, FieldDefinition> = new Map<
  string,
  FieldDefinition
>([
  ...Object.keys(FIELD_LABELS["en-US"]).map(
    (name) => [name, zoteroField(name)] as const,
  ),
  [
    "itemType",
    fromScan({
      read: (row) => row.itemType,
      sortKey: (row) => row.itemType,
      filter: { type: "string", read: (item) => item.scan.itemType },
    }),
  ],
  ["dateAdded", scanTimestamp("dateAdded")],
  ["dateModified", scanTimestamp("dateModified")],
  ["lastRead", lastReadField],
  ["lastActivity", lastActivityField],
  ["lastActivitySource", lastActivitySourceField],
  [CITING_PAPER_COUNT, citingPaperCountField],
  ["library", libraryField],
  ["key", keyField],
  ["indexedKey", indexedKeyField],
  ["custom", customField],
  ["creators", creatorsField],
  ["firstAuthor", firstAuthorField],
  ["creatorLine", creatorLineField],
  ["tags", tagsField],
  ["collections", collectionsField],
  ["attachments", attachmentsField],
  [
    "annotations",
    recordField({
      vocabulary: () => annotationVocabulary(),
      list: true,
      rows: (item) => item.annotations ?? [],
      needs: (annotations) => ({ annotations }),
    }),
  ],
  [
    "notes",
    recordField({
      vocabulary: () => noteVocabulary(),
      list: true,
      rows: (item) => item.notes ?? [],
      needs: (notes) => ({ notes }),
    }),
  ],
]);

export const DEFAULT_FIELDS: readonly string[] = [
  "itemType",
  "title",
  "creators",
  "date",
  "dateModified",
];

export function fieldDefinition(name: string): FieldDefinition | undefined {
  return FIELDS.get(name);
}

export type FilterField<Item = QueryItem, Needs = FieldNeeds> =
  | {
      readonly filterable: true;
      readonly value: FilterValueDefinition<Item>;
      readonly needs: Needs;
      readonly customField?: string;
      readonly navigation?: FilterNavigation<Needs>;
    }
  | { readonly filterable: false };

export function filterField(name: string): FilterField | undefined {
  const definition = FIELDS.get(name);
  if (!definition) return undefined;
  return definitionFilter(definition);
}

const CHILD_RELATIONS: readonly ChildRelation[] = [
  "attachments",
  "annotations",
  "notes",
];

const UNLOADED_ELEMENT = null;

function emptinessField(name: string): FilterField | undefined {
  const field = filterField(name);
  const relation = CHILD_RELATIONS.find((relation) => relation === name);
  if (!relation || !field?.filterable) return undefined;
  return {
    ...field,
    needs: { nonEmpty: [relation] },
    value: {
      type: "list",
      read: (item) => {
        const list = item[relation];
        const some = list
          ? list.length > 0
          : item.nonEmpty?.get(relation)?.has(item.scan.itemID);
        return some ? [UNLOADED_ELEMENT] : [];
      },
    },
  };
}

const ELEMENT_COLORS: ReadonlyMap<string, typeof colorsOf> = new Map([
  ["annotations", colorsOf],
]);

function filterEmptinessField(
  node: FilterNode<never>,
): FilterField | undefined {
  if (
    node.kind !== "element" ||
    node.name !== "filter" ||
    node.subject.kind !== "field"
  )
    return undefined;
  const colors = ELEMENT_COLORS.get(node.subject.name)?.(node.expression);
  if (!colors) return undefined;
  return {
    filterable: true,
    needs: { withColors: [colors] },
    value: {
      type: "list",
      read: (item) =>
        item.withColors?.get(colors)?.has(item.scan.itemID)
          ? [UNLOADED_ELEMENT]
          : [],
    },
  };
}

export function customFilterValue(name: string): {
  value: FilterValueDefinition;
  needs: FieldNeeds;
} {
  return {
    value: {
      type: "string",
      read: (item) => item.hydrated.custom.get(name) ?? null,
    },
    needs: { custom: [name] },
  };
}

export const itemFilterRegistry: FilterRegistry<QueryItem, FieldNeeds> = {
  field: filterField,
  emptinessField,
  filterEmptinessField,
  custom: customFilterValue,
  longForms: LONG_FORMS.items,
};

export const BUILT_IN_NAMES: readonly string[] = [...FIELDS.keys()];

export function isStoredStringField(name: string): boolean {
  const definition = FIELDS.get(name);
  if (definition?.filter?.type !== "string") return false;
  const needs = definition.needs([]);
  return (
    needs.builtIn?.length === 1 &&
    needs.builtIn[0] === name &&
    needs.custom === undefined &&
    !needs.relations
  );
}
