import type { CreatorFieldMode } from "#lib/zt-creator.ts";

import { logText } from "@zotlit/shared/log-text";
import { logLibrary } from "@zotlit/shared/logging";
import type {
  Collection as WebApiCollection,
  Item as WebApiItem,
  ItemData as WebApiItemData,
} from "@zotlit/zotero-api";
import {
  isSingleFieldCreator,
  storedFileFacts,
} from "@zotlit/zotero-api/object";
import {
  accessDateToSql,
  annotationColor,
  annotationValue,
  attachmentLastRead,
  attachmentPath,
  canonicalCharset,
  cleanNoteText,
  fieldText,
  hyphenateIsbnField,
  isoToSql,
  normalizeText,
  noteToTitle,
  singleLineFieldValue,
  strToMultipart,
  wrapNote,
} from "@zotlit/zotero-compat";
import { isMultipartDate } from "@zotlit/zotero-types/date";

import type { ReplicaVocabulary } from "./vocabulary.ts";

import { CHILD_ITEM_TYPES } from "#lib/item-types.ts";
import { annotationTypeFromName } from "#lib/zt-annot.ts";
import { linkModeFromName } from "#lib/zt-attach.ts";

export const CATEGORY = ["zotlit", "db", "replica"] as const;

export type ReplicaObjectType = "collection" | "item";

export interface ReplicaProblem {
  readonly objectType: ReplicaObjectType;
  readonly key: string;
  readonly version: number;
  readonly reason:
    | "unknownItemType"
    | "unknownAnnotationType"
    | "unknownLinkMode"
    | "missingParent"
    | "parentCycle";
  readonly detail: string;
}

export interface NormalizeOptions {
  readonly isGroup: boolean;
  readonly timeZone: string;
  readonly locale: string | undefined;
  readonly currentYear: number;
  readonly writtenAt: string;
}

export type CollectionRow = [
  key: string,
  name: string,
  version: number,
  parentKey: string | null,
  deleted: 0 | 1,
];
export type ItemRow = [
  key: string,
  itemTypeID: number,
  dateAdded: string,
  dateModified: string,
  version: number,
];
export type FieldRow = [key: string, fieldID: number, value: string];
export type CreatorRow = [
  key: string,
  firstName: string,
  lastName: string,
  fieldMode: CreatorFieldMode,
  creatorTypeID: number,
  orderIndex: number,
];
export type TagRow = [key: string, name: string, type: 0 | 1];
export type MemberRow = [key: string, collectionKey: string];
export type RelationRow = [key: string, predicate: string, object: string];
export type NoteRow = [
  key: string,
  parentKey: string | null,
  note: string,
  title: string,
];
export type AttachmentRow = [
  key: string,
  parentKey: string | null,
  linkMode: number,
  contentType: string | null,
  charset: string | null,
  path: string | null,
  lastRead: number | null,
  storageModTime: number | null,
  storageHash: string | null,
  size: number | null,
];
export type AnnotationRow = [
  key: string,
  parentKey: string | null,
  type: number,
  authorName: string | null,
  text: string | null,
  comment: string | null,
  color: string | null,
  pageLabel: string | null,
  sortIndex: string,
  position: string,
];
export type UserRow = [userID: number, name: string];
export type GroupItemRow = [
  key: string,
  createdByUserID: number | null,
  lastModifiedByUserID: number | null,
];
export type SearchCreator = [
  firstName: string,
  lastName: string,
  fieldMode: number,
];
export type SearchRow = [
  key: string,
  title: string,
  shortTitle: string,
  publicationTitle: string | null,
  court: string | null,
  date: string | null,
  citationKey: string,
  modified: string,
];
export type SearchCreatorRow = [
  key: string,
  firstName: string,
  lastName: string,
  fieldMode: number,
  language: string | null,
];

export interface ReplicaBatch {
  readonly collections: CollectionRow[];
  readonly items: ItemRow[];
  readonly fields: FieldRow[];
  readonly creators: CreatorRow[];
  readonly tags: TagRow[];
  readonly members: MemberRow[];
  readonly relations: RelationRow[];
  readonly notes: NoteRow[];
  readonly attachments: AttachmentRow[];
  readonly annotations: AnnotationRow[];
  readonly trash: string[];
  readonly users: UserRow[];
  readonly groupItems: GroupItemRow[];
  readonly search: SearchRow[];
  readonly searchCreators: SearchCreatorRow[];
  readonly problems: ReplicaProblem[];
}

export interface ReplicaRecords {
  readonly collections?: readonly WebApiCollection[];
  readonly items?: readonly WebApiItem[];
}

const NON_FIELD_MEMBERS = new Set([
  "key",
  "version",
  "itemType",
  "note",
  "md5",
  "mtime",
  "collections",
  "parentItem",
  "deleted",
  "inPublications",
  "creators",
  "tags",
  "relations",
  "dateAdded",
  "dateModified",
  "lastRead",
  "linkMode",
  "filename",
  "contentType",
  "charset",
  "path",
  "annotationType",
  "annotationAuthorName",
  "annotationText",
  "annotationComment",
  "annotationColor",
  "annotationPageLabel",
  "annotationSortIndex",
  "annotationPosition",
]);

const CHILD_TYPES = new Set<string>(CHILD_ITEM_TYPES);

export function normalize(
  records: ReplicaRecords,
  vocabulary: ReplicaVocabulary,
  options: NormalizeOptions,
): ReplicaBatch {
  const batch: ReplicaBatch = {
    collections: [],
    items: [],
    fields: [],
    creators: [],
    tags: [],
    members: [],
    relations: [],
    notes: [],
    attachments: [],
    annotations: [],
    trash: [],
    users: [],
    groupItems: [],
    search: [],
    searchCreators: [],
    problems: [],
  };
  const dates = new Map<string, string>();
  const date = (value: string | undefined) => {
    if (value === undefined) return options.writtenAt;
    const known = dates.get(value);
    if (known !== undefined) return known;
    const stored = isoToSql(value, options.timeZone) ?? options.writtenAt;
    dates.set(value, stored);
    return stored;
  };
  for (const { data } of records.collections ?? []) {
    batch.collections.push([
      data.key,
      normalizeText(data.name),
      data.version,
      data.parentCollection === false ? null : data.parentCollection,
      data.deleted === true || data.deleted === 1 ? 1 : 0,
    ]);
  }
  const unusableFiles: string[] = [];
  for (const item of records.items ?? []) {
    const { data } = item;
    const itemTypeID = vocabulary.itemTypeID(data.itemType);
    if (itemTypeID === undefined) {
      logLibrary({
        level: "warn",
        category: CATEGORY,
        message:
          "Skipped item {key}: the Zotero schema of this version has no item type {itemType}",
        properties: {
          key: logText("key", data.key),
          itemType: logText("schemaWord", data.itemType),
        },
      });
      batch.problems.push({
        objectType: "item",
        key: data.key,
        version: data.version,
        reason: "unknownItemType",
        detail: `unknown item type ${data.itemType}`,
      });
      continue;
    }
    const invalid = unknownValue(data);
    if (invalid) {
      batch.problems.push(invalid);
      continue;
    }
    const modified = date(data.dateModified);
    batch.items.push([
      data.key,
      itemTypeID,
      date(data.dateAdded),
      modified,
      data.version,
    ]);
    const fields = normalizeFields(batch, data, { vocabulary, options });
    const creators = normalizeCreators(batch, data, vocabulary);
    normalizeTags(batch, data);
    const parentKey =
      typeof data.parentItem === "string" && data.parentItem !== ""
        ? data.parentItem
        : null;
    if (parentKey === null) {
      for (const collection of new Set(data.collections ?? []))
        batch.members.push([data.key, collection]);
    }
    normalizeRelations(batch, data);
    if (data.deleted === true || data.deleted === 1) batch.trash.push(data.key);
    if (CHILD_TYPES.has(data.itemType)) {
      normalizeChild(batch, item, { isGroup: options.isGroup, unusableFiles });
    } else if (data.deleted !== true && data.deleted !== 1) {
      const named = (name: string) => {
        const id = vocabulary.fieldForType(data.itemType, name)?.id;
        return id === undefined ? null : (fields.get(id) ?? null);
      };
      batch.search.push([
        data.key,
        named("title") ?? "",
        named("shortTitle") ?? "",
        named("publicationTitle"),
        named("court"),
        named("date"),
        named("citationKey") ?? "",
        modified,
      ]);
      const language = named("language");
      for (const name of creators)
        batch.searchCreators.push([data.key, ...name, language]);
    }
    if (options.isGroup) {
      const userID = (role: "createdByUser" | "lastModifiedByUser") => {
        const user = item.meta?.[role];
        if (!user) return null;
        batch.users.push([user.id, user.name || user.username]);
        return user.id;
      };
      batch.groupItems.push([
        data.key,
        userID("createdByUser"),
        userID("lastModifiedByUser"),
      ]);
    }
  }
  if (unusableFiles.length > 0)
    logLibrary({
      level: "warn",
      category: CATEGORY,
      message:
        "Stored {dropped} attachments without the file facts that Zotero sent in a form ZotLit cannot use: {keys}",
      properties: {
        dropped: unusableFiles.length,
        keys: unusableFiles.map((key) => logText("key", key)),
      },
    });
  return batch;
}

function unknownValue(data: WebApiItemData): ReplicaProblem | undefined {
  const [reason, member, value] =
    data.itemType === "annotation" &&
    (data.annotationType === undefined ||
      annotationTypeFromName(data.annotationType) === undefined)
      ? ([
          "unknownAnnotationType",
          "annotation type",
          data.annotationType,
        ] as const)
      : data.itemType === "attachment" &&
          (data.linkMode === undefined ||
            linkModeFromName(data.linkMode) === undefined)
        ? (["unknownLinkMode", "link mode", data.linkMode] as const)
        : [];
  if (reason === undefined) return undefined;
  logLibrary({
    level: "warn",
    category: CATEGORY,
    message: "Skipped item {key}: unknown {member} {value}",
    properties: {
      key: logText("key", data.key),
      member,
      value: logText("schemaWord", String(value)),
    },
  });
  return {
    objectType: "item",
    key: data.key,
    version: data.version,
    reason,
    detail: `unknown ${member} ${String(value)}`,
  };
}

function logIgnoredField(key: string, field: string, reason: string): void {
  logLibrary({
    level: "warn",
    category: CATEGORY,
    message: "Ignored field {field} of item {key}: {reason}",
    properties: {
      key: logText("key", key),
      field: logText("schemaWord", field),
      reason,
    },
  });
}

function normalizeFields(
  batch: ReplicaBatch,
  data: WebApiItemData,
  {
    vocabulary,
    options,
  }: { vocabulary: ReplicaVocabulary; options: NormalizeOptions },
): Map<number, string> {
  const stored = new Map<number, string>();
  for (const [name, raw] of Object.entries(data)) {
    if (NON_FIELD_MEMBERS.has(name)) continue;
    let value: string;
    if (typeof raw === "number" && name === "accessDate") {
      logIgnoredField(data.key, name, "invalid access date");
      continue;
    } else if (typeof raw === "number") value = fieldText(raw);
    else if (typeof raw === "string" && name === "accessDate" && raw !== "") {
      const access = accessDateToSql(raw, options.timeZone);
      if (access === undefined) {
        logIgnoredField(data.key, name, "invalid access date");
        continue;
      }
      value = access;
    } else if (typeof raw === "string") value = fieldText(raw);
    else {
      if (raw !== null && raw !== undefined && raw !== false) {
        logIgnoredField(data.key, name, "not a text or a number");
      }
      continue;
    }
    if (value === "") continue;
    if (!vocabulary.isField(name)) {
      logIgnoredField(
        data.key,
        name,
        "the Zotero schema of this version has no such field",
      );
      continue;
    }
    const field = vocabulary.fieldForType(data.itemType, name);
    if (field === undefined) {
      logIgnoredField(data.key, name, "not a field of this item type");
      continue;
    }
    value = singleLineFieldValue(field.name, value);
    if (field.name === "ISBN") value = hyphenateIsbnField(value);
    if (vocabulary.isDateField(field.name) && !isMultipartDate(value)) {
      value = strToMultipart(value, options);
    }
    stored.set(field.id, value.toWellFormed());
  }
  for (const [fieldID, value] of [...stored].sort(([a], [b]) => a - b))
    batch.fields.push([data.key, fieldID, value]);
  return stored;
}

function normalizeCreators(
  batch: ReplicaBatch,
  data: WebApiItemData,
  vocabulary: ReplicaVocabulary,
): SearchCreator[] {
  const names: SearchCreator[] = [];
  for (const [position, creator] of (data.creators ?? []).entries()) {
    let firstName = "";
    let lastName: string;
    let fieldMode: CreatorFieldMode = 0;
    if (isSingleFieldCreator(creator)) {
      lastName = normalizeText(creator.name);
      fieldMode = 1;
    } else {
      firstName = normalizeText(creator.firstName ?? "");
      lastName = normalizeText(creator.lastName ?? "");
    }
    const creatorType = vocabulary.creatorTypeForItem(
      data.itemType,
      creator.creatorType,
    );
    if (creatorType === undefined) {
      logLibrary({
        level: "warn",
        category: CATEGORY,
        message:
          "Ignored creator {position} of item {key}: item type {itemType} has no creator types",
        properties: {
          key: logText("key", data.key),
          position,
          itemType: logText("schemaWord", data.itemType),
        },
      });
      continue;
    }
    if (!creatorType.valid) {
      logLibrary({
        level: "warn",
        category: CATEGORY,
        message:
          "Creator type {creatorType} is not valid for item type {itemType} of item {key}; the primary creator type is stored",
        properties: {
          key: logText("key", data.key),
          creatorType: logText("schemaWord", creator.creatorType),
          itemType: logText("schemaWord", data.itemType),
        },
      });
    }
    const first = firstName.toWellFormed();
    const last = lastName.toWellFormed();
    batch.creators.push([
      data.key,
      first,
      last,
      fieldMode,
      creatorType.id,
      names.length,
    ]);
    names.push([first, last, fieldMode]);
  }
  return names;
}

function normalizeTags(batch: ReplicaBatch, data: WebApiItemData): void {
  const types = new Map<string, 0 | 1>();
  for (const tag of data.tags ?? []) {
    const name = normalizeText(String(tag.tag));
    if (name === "") continue;
    types.set(name.toWellFormed(), tag.type === 1 ? 1 : 0);
  }
  for (const [name, type] of types) batch.tags.push([data.key, name, type]);
}

function normalizeRelations(batch: ReplicaBatch, data: WebApiItemData): void {
  const seen = new Set<string>();
  for (const [predicate, objects] of Object.entries(data.relations ?? {})) {
    for (const object of typeof objects === "string" ? [objects] : objects) {
      const pair = JSON.stringify([predicate, object]);
      if (seen.has(pair)) continue;
      seen.add(pair);
      batch.relations.push([data.key, predicate, object]);
    }
  }
}

function normalizeChild(
  batch: ReplicaBatch,
  item: WebApiItem,
  {
    isGroup,
    unusableFiles,
  }: { readonly isGroup: boolean; readonly unusableFiles: string[] },
): void {
  const { data } = item;
  const parentKey =
    typeof data.parentItem === "string" && data.parentItem !== ""
      ? data.parentItem
      : null;
  const isNote = data.itemType === "note";
  const isAttachment = data.itemType === "attachment";
  if ((isNote || isAttachment) && data.linkMode !== "embedded_image") {
    const text = cleanNoteText(typeof data.note === "string" ? data.note : "");
    if (isNote || text !== "")
      batch.notes.push([
        data.key,
        isNote ? parentKey : null,
        wrapNote(text),
        noteToTitle(text),
      ]);
  }
  if (isAttachment) {
    const file = storedFileFacts(item);
    if (file.unusable.length > 0) unusableFiles.push(data.key);
    batch.attachments.push([
      data.key,
      parentKey,
      linkModeFromName(data.linkMode!)!,
      data.contentType || null,
      canonicalCharset(data.charset) ?? null,
      attachmentPath(data.linkMode, data) ?? null,
      isGroup ? null : (attachmentLastRead(data.lastRead) ?? null),
      file.mtime,
      file.md5,
      file.size,
    ]);
  }
  if (data.itemType === "annotation") {
    const hasText =
      data.annotationType === "highlight" ||
      data.annotationType === "underline";
    batch.annotations.push([
      data.key,
      parentKey,
      annotationTypeFromName(data.annotationType!)!,
      annotationValue(data.annotationAuthorName) ?? null,
      hasText ? (annotationValue(data.annotationText) ?? null) : null,
      annotationValue(data.annotationComment) ?? null,
      annotationColor(data.annotationColor) ?? null,
      annotationValue(data.annotationPageLabel) ?? null,
      annotationValue(data.annotationSortIndex) ?? "",
      typeof data.annotationPosition === "string"
        ? data.annotationPosition
        : "",
    ]);
  }
}
