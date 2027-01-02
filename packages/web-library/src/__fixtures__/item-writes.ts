import { Schema } from "effect";

import { regex } from "@zotlit/config/regex";
import type { ItemData, Setting, Tag } from "@zotlit/zotero-api";
import { isItemKey } from "@zotlit/zotero-types/keys";

import type { FakeItemMeta, FakeLibrary, FakeUser } from "./fake-zotero-api.ts";

const CONTROL_CHARACTERS_RE = regex("[\\u0000-\\u0008\\u000b-\\u001f\\u007f]", "g");
const MAX_WRITE_ITEMS = 50;
const MAX_TEXT_CHARACTERS = 7500;
const MAX_PAGE_LABEL_BYTES = 50;
const MAX_POSITION_BYTES = 65535;
const MAX_TAG_CHARACTERS = 255;
const TEXT_TYPES = new Set(["highlight", "underline"]);
const FIRST_TIME = Temporal.Instant.from("2026-01-05T10:00:00Z");
const COLOR_RE = regex("^#[0-9a-f]{6}$");
const PDF_SORT_INDEX_RE = regex("^\\d{5}\\|\\d{6}\\|\\d{5}$");
const WRITTEN_FIELDS = new Set([
  "itemType",
  "parentItem",
  "annotationType",
  "annotationText",
  "annotationComment",
  "annotationColor",
  "annotationPageLabel",
  "annotationSortIndex",
  "annotationPosition",
]);

class WriteRefusal extends Schema.TaggedError<
  WriteRefusal,
  { readonly brand: unique symbol }
>()("WriteRefusal", {
  code: Schema.Int,
  message: Schema.String,
  data: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
}) {}

export const isWriteRefusal = Schema.is(WriteRefusal);

function refuse(
  code: number,
  message: string,
  data?: Readonly<Record<string, unknown>>,
): WriteRefusal {
  return WriteRefusal.make({ code, message, ...(data && { data }) });
}

export interface FakeWriter {
  readonly user: FakeUser;
  readonly canEdit: boolean;
  readonly seesNotes: boolean;
}

export function parseItems(body: string): readonly unknown[] {
  const items: unknown = JSON.parse(body, (_name, value: unknown) =>
    typeof value === "string"
      ? value.replaceAll(CONTROL_CHARACTERS_RE, "")
      : value,
  );
  if (!Array.isArray(items))
    throw refuse(400, "Uploaded data must be a JSON array");
  if (items.length > MAX_WRITE_ITEMS)
    throw refuse(
      413,
      `Cannot add more than ${MAX_WRITE_ITEMS} items at a time`,
    );
  return items;
}

export function checkDelete(
  library: FakeLibrary,
  key: string,
  header: string | undefined,
): void {
  if (header === undefined)
    throw refuse(
      428,
      "If-Unmodified-Since-Version must be provided for delete requests",
    );
  const expected = Number(header);
  const stored = library.items.get(key);
  if (!stored && expected > 0)
    throw refuse(412, `Item not found (expected version ${header})`);
  if (stored && stored.version > expected)
    throw modified("Item", expected, stored.version);
}

interface Written {
  readonly key: string;
  readonly changed: boolean;
}

export function writeItem(
  library: FakeLibrary,
  input: unknown,
  writer: FakeWriter,
): Written {
  if (typeof input !== "object" || input === null)
    throw refuse(400, "Invalid value; expected JSON item object");
  const { key, version, ...sent } = input as Partial<ItemData>;
  if (key === undefined || !isItemKey(key))
    throw refuse(400, `'${key}' is not a valid item key`);
  const stored = library.items.get(key);
  checkVersion(version, stored?.version ?? 0);
  const itemType = sent.itemType ?? stored?.data.itemType;
  return itemType === undefined || ["annotation", "note"].includes(itemType)
    ? writeAnnotation(library, { key, ...sent }, writer)
    : writePaperOrFile(library, { key, ...sent, itemType }, writer);
}

const PAPER_FIELDS = new Set([
  "key",
  "itemType",
  "title",
  "parentItem",
  "collections",
  "deleted",
  "lastRead",
]);

function writePaperOrFile(
  library: FakeLibrary,
  sent: Partial<ItemData> & Pick<ItemData, "key" | "itemType">,
  { user, canEdit }: FakeWriter,
): Written {
  const { key } = sent;
  const unknown = Object.keys(sent).find((name) => !PAPER_FIELDS.has(name));
  if (unknown !== undefined)
    throw refuse(501, `The fake Zotero API writes no '${unknown}' here`);
  const { lastRead } = sent;
  if (lastRead !== undefined) checkLastRead(library, sent.itemType, lastRead);
  const stored = library.items.get(key)?.data;
  const {
    deleted,
    parentItem,
    collections = [],
    ...next
  } = { ...stored, ...sent };
  if (typeof parentItem === "string") {
    if (collections.length > 0)
      throw refuse(400, "Child items cannot be assigned to collections");
    const parent = library.items.get(parentItem)?.data;
    if (!parent)
      throw refuse(409, `Parent item ${parentItem} not found`, { parentItem });
    if (["attachment", "note", "annotation"].includes(parent.itemType))
      throw refuse(409, "Parent item cannot be a note or attachment", {
        parentItem,
      });
  }
  for (const collection of collections)
    if (!library.collections.has(collection))
      throw refuse(409, `Collection ${collection} not found`, { collection });
  if (!canEdit)
    throw refuse(403, `Cannot edit item ${key} in library ${library.ref.id}`);
  const place =
    typeof parentItem === "string" ? { parentItem } : { collections };
  const meta = writtenMeta(library, key, user);
  const timestamp = FIRST_TIME.add({ seconds: library.version }).toString();
  library.putItem({
    relations: {},
    tags: [],
    dateAdded: timestamp,
    ...next,
    ...place,
    dateModified: timestamp,
    ...(isTrue(deleted) && { deleted: 1 }),
  });
  library.items.get(key)!.meta = meta;
  return { key, changed: true };
}

function checkLastRead(
  { ref }: FakeLibrary,
  itemType: string,
  lastRead: unknown,
): void {
  if (itemType !== "attachment")
    throw refuse(400, "'lastRead' is valid only for attachment items");
  if (ref.type !== "user")
    throw refuse(400, "'lastRead' is valid only for user library items");
  if (!Number.isInteger(lastRead))
    throw refuse(400, "'lastRead' must be a Unix timestamp integer");
}

/** zotero.org stores a setting that is equal to the held one as no change. */
export function writeSetting(
  library: FakeLibrary,
  name: string,
  body: string,
): void {
  const { value, version } = JSON.parse(body) as Partial<Setting>;
  const held = library.settings.get(name);
  const expected = Number(version);
  if (!held && expected > 0)
    throw refuse(412, `Setting not found (expected version ${expected})`);
  if (held && version === undefined)
    throw refuse(
      428,
      "Either If-Unmodified-Since-Version or object version property must be provided for key-based writes",
    );
  if (held && held.version > expected)
    throw modified("Setting", expected, held.version);
  if (!name.startsWith("lastRead_"))
    throw refuse(501, `The fake Zotero API writes no setting '${name}'`);
  if (!Number.isInteger(value)) throw refuse(400, "'value' must be an integer");
  if (library.ref.type !== "user")
    throw refuse(400, "lastRead can only be set in user library");
  if (held?.value !== value) library.putSetting(name, value);
}

function writeAnnotation(
  library: FakeLibrary,
  {
    key,
    tags,
    deleted,
    ...sent
  }: Partial<ItemData> & Pick<ItemData, "key">,
  { user, canEdit }: FakeWriter,
): Written {
  const stored = library.items.get(key);
  const fields =
    sent.annotationText !== undefined
      ? {
          ...sent,
          annotationText: cut(sent.annotationText, MAX_TEXT_CHARACTERS),
        }
      : sent;
  const next = { ...stored?.data, ...fields };
  checkFields(library, fields, next);
  if (!canEdit)
    throw refuse(403, `Cannot edit item ${key} in library ${library.ref.id}`);
  const nextTags = tags ? writtenTags(tags) : (stored?.data.tags ?? []);
  const trashed = isTrue(deleted ?? stored?.data.deleted);
  const changed =
    !stored ||
    trashed !== isTrue(stored.data.deleted) ||
    // The server compares no tags: each list that is not empty is a change.
    (tags !== undefined &&
      nextTags.length + (stored.data.tags?.length ?? 0) > 0) ||
    Object.entries(fields).some(([name, value]) => value !== stored.data[name]);
  if (!changed) {
    library.version += 1;
    return { key, changed: false };
  }
  const meta = writtenMeta(library, key, user);
  const timestamp = FIRST_TIME.add({ seconds: library.version }).toString();
  const { deleted: _deleted, ...kept } = next;
  library.putItem({
    relations: {},
    dateAdded: timestamp,
    ...(TEXT_TYPES.has(next.annotationType!) && { annotationText: "" }),
    ...kept,
    itemType: "annotation",
    key,
    tags: nextTags,
    dateModified: timestamp,
    ...(trashed && { deleted: 1 }),
  });
  library.items.get(key)!.meta = meta;
  return { key, changed: true };
}

function modified(
  object: "Item" | "Setting",
  expected: number,
  found: number,
): WriteRefusal {
  return refuse(
    412,
    `${object} has been modified since specified version (expected ${expected}, found ${found})`,
  );
}

function checkVersion(version: unknown, found: number): void {
  if (version === undefined || version === null)
    throw refuse(
      428,
      "Either If-Unmodified-Since-Version or 'version' property must be provided for 'key'-based writes",
    );
  const expected = Number(version);
  if (found > expected) throw modified("Item", expected, found);
  if (expected > 0 && found === 0)
    throw refuse(
      404,
      `Item doesn't exist (expected version ${expected}; use 0 instead)`,
    );
}

function checkFields(
  library: FakeLibrary,
  fields: Partial<ItemData>,
  next: Partial<ItemData>,
): void {
  if (next.itemType === undefined)
    throw refuse(400, "'itemType' property not provided");
  const unknown = Object.keys(fields).find((name) => !WRITTEN_FIELDS.has(name));
  if (next.itemType !== "annotation" || unknown !== undefined)
    throw refuse(
      501,
      `The fake Zotero API writes annotations, files and papers only, and no '${unknown ?? next.itemType}'`,
    );
  const {
    annotationText,
    annotationColor,
    annotationPageLabel,
    annotationPosition,
    annotationSortIndex,
  } = fields;
  if (annotationText !== undefined && !TEXT_TYPES.has(next.annotationType!))
    throw refuse(
      400,
      "'annotationText' can only be set for highlight and underline annotations",
    );
  const { parentItem } = next;
  if (typeof parentItem !== "string")
    throw refuse(400, "Annotation item must have a parent item");
  const parent = library.items.get(parentItem)?.data;
  if (!parent)
    throw refuse(409, `Parent item ${parentItem} not found`, {
      parentItem,
    });
  if (parent.contentType !== "application/pdf")
    throw refuse(
      400,
      `Parent item ${library.ref.id}/${parentItem} of ${next.annotationType} annotation must be a PDF attachment`,
    );
  if (annotationColor !== undefined && !COLOR_RE.test(annotationColor))
    throw refuse(400, "annotationColor must be a hex color (e.g., '#FF0000')");
  if (
    annotationSortIndex !== undefined &&
    !PDF_SORT_INDEX_RE.test(annotationSortIndex)
  )
    throw refuse(400, `Invalid sortIndex '${annotationSortIndex}'`);
  if (byteLength(annotationPageLabel) > MAX_PAGE_LABEL_BYTES)
    throw refuse(
      400,
      `Annotation page label is too long for attachment ${parentItem}`,
    );
  if (byteLength(annotationPosition) > MAX_POSITION_BYTES)
    throw refuse(
      400,
      `Annotation position is too long for attachment ${parentItem}`,
    );
}

function writtenTags(tags: readonly Tag[]): Tag[] {
  return tags.flatMap(({ tag, type = 0 }) => {
    const name = tag.trim();
    if (Array.from(name).length > MAX_TAG_CHARACTERS)
      throw refuse(413, `Tag '${cut(name, 50)}…' too long`, {
        tag: name,
      });
    if (name === "") return [];
    return [{ tag: name, ...(type !== 0 && { type }) }];
  });
}

function writtenMeta(
  library: FakeLibrary,
  key: string,
  user: FakeUser,
): FakeItemMeta {
  const stored = library.items.get(key)?.meta;
  if (library.ref.type === "user") return stored ?? {};
  const createdByUser = stored
    ? stored.createdByUser
    : (library.deletions.find(
        (deletion) => deletion.objectType === "item" && deletion.key === key,
      )?.createdByUser ?? user);
  const { lastModifiedByUser: _previous, ...kept } = stored ?? {};
  return {
    ...kept,
    ...(createdByUser && { createdByUser }),
    ...(createdByUser?.id !== user.id && { lastModifiedByUser: user }),
  };
}

function isTrue(deleted: ItemData["deleted"]): boolean {
  return deleted === true || deleted === 1;
}

function cut(text: string, characters: number): string {
  return Array.from(text).slice(0, characters).join("");
}

function byteLength(text = ""): number {
  return new TextEncoder().encode(text).byteLength;
}
