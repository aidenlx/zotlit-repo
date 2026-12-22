import type { Item } from "#queries/items.ts";
import type { SQLInputValue } from "node:sqlite";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import { createFixtureSchema } from "@zotlit/db-testing";
import { ZOTERO_DATE_FIELDS } from "@zotlit/zotero-types";
import fixture from "@zotlit/zotero-types/fixtures/item-to-csl.json" with { type: "json" };
import zoteroSchema from "@zotlit/zotero-types/schema.json" with { type: "json" };

import { itemToCsl } from "./zt-csl-item.ts";

import { readLibraryItems } from "#__fixtures__/library-reads.ts";
import { connectClient } from "#desktop/node-client.ts";
import { USER_LIBRARY_ID } from "#lib/constants.ts";
import { CHILD_ITEM_TYPES } from "#lib/item-types.ts";

interface NativeCreator {
  creatorType: string;
  firstName?: string;
  lastName?: string;
  fieldMode?: number;
}

interface NativeItem {
  itemType: string;
  creators?: readonly NativeCreator[];
  [field: string]: unknown;
}

interface ItemToCslFixture {
  zoteroVersion: string;
  schemaVersion: number;
  cases: Readonly<
    Record<string, { item: NativeItem; csl: Readonly<Record<string, unknown>> }>
  >;
}

interface SchemaItemType {
  itemType: string;
  fields: readonly { field: string; baseField?: string }[];
  creatorTypes: readonly { creatorType: string; primary?: boolean }[];
}

const corpus: ItemToCslFixture = fixture;
const schemaItemTypes: readonly SchemaItemType[] = zoteroSchema.itemTypes;

const USER = {
  userID: 654321,
  localUserKey: "XmplKey8",
  username: "sample-reader",
};

const SEED_TIMESTAMP = "2024-01-15 10:00:00";

describe(`itemToCsl: Zotero ${corpus.zoteroVersion} corpus`, () => {
  it("pins the fixture to the Zotero schema the mapper generates from", () => {
    expect(corpus.schemaVersion).toBe(zoteroSchema.version);
  });

  it("covers every regular item type of the pinned schema", () => {
    const regular = schemaItemTypes
      .map(({ itemType }) => itemType)
      .filter((itemType) => !isChildItemType(itemType));

    expect(Object.keys(corpus.cases).toSorted()).toEqual(regular.toSorted());
  });

  it("matches Zotero's CSL-JSON for every regular item type", () => {
    using sqlite = new DatabaseSync(":memory:");
    createFixtureSchema(sqlite);
    seedCorpus(sqlite);
    const db = connectClient(sqlite);

    const hydrated = new Map<string, Item>(
      readLibraryItems(db, USER_LIBRARY_ID).map((item) => [
        item.fields.itemType,
        item,
      ]),
    );
    expect(hydrated.size).toBe(Object.keys(corpus.cases).length);

    for (const [itemType, { csl }] of Object.entries(corpus.cases)) {
      const item = hydrated.get(itemType);
      expect.soft(item, itemType).toBeDefined();
      if (!item) continue;
      expect
        .soft(comparable(itemToCsl(item, USER)), itemType)
        .toEqual(coerceDateParts(comparable(csl)));
    }
  });
});

function isChildItemType(itemType: string): boolean {
  return CHILD_ITEM_TYPES.some((childType) => childType === itemType);
}

function comparable(
  csl: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const { id: _id, accessed: _accessed, ...rest } = csl;
  return rest;
}

function coerceDateParts(
  csl: Record<string, unknown>,
): Record<string, unknown> {
  for (const [variable, value] of Object.entries(csl)) {
    if (typeof value !== "object" || value === null) continue;
    const parts = (value as { "date-parts"?: unknown })["date-parts"];
    if (!Array.isArray(parts)) continue;
    csl[variable] = {
      ...value,
      "date-parts": parts.map((part: unknown[]) => part.map(Number)),
    };
  }
  return csl;
}

class LookupTable {
  readonly #ids = new Map<string, number>();

  id(name: string): number {
    const existing = this.#ids.get(name);
    if (existing !== undefined) return existing;
    const id = this.#ids.size + 1;
    this.#ids.set(name, id);
    return id;
  }

  rows<T>(build: (name: string, id: number) => T): T[] {
    return [...this.#ids].map(([name, id]) => build(name, id));
  }
}

type Row = Readonly<Record<string, SQLInputValue>>;

function insertRows(
  sqlite: DatabaseSync,
  table: string,
  rows: readonly Row[],
): void {
  for (const row of rows) {
    const columns = Object.keys(row);
    sqlite
      .prepare(
        `insert into ${table} (${columns.join(", ")}) values (${columns.map(() => "?").join(", ")})`,
      )
      .run(...Object.values(row));
  }
}

function seedCorpus(sqlite: DatabaseSync): void {
  const fieldNames = new LookupTable();
  const values = new LookupTable();
  const creatorTypeNames = new LookupTable();
  const itemTypes: Row[] = [];
  const items: Row[] = [];
  const itemTypeCreatorTypes: Row[] = [];
  const creators: Row[] = [];
  const itemCreators: Row[] = [];
  const itemData: Row[] = [];

  for (const [index, [itemType, { item }]] of Object.entries(
    corpus.cases,
  ).entries()) {
    const id = index + 1;
    itemTypes.push({ itemTypeID: id, typeName: itemType });
    items.push({
      itemID: id,
      itemTypeID: id,
      libraryID: USER_LIBRARY_ID,
      key: `FIXT${String(id).padStart(4, "0")}`,
      dateAdded: SEED_TIMESTAMP,
      dateModified: SEED_TIMESTAMP,
      clientDateModified: SEED_TIMESTAMP,
    });

    for (const { creatorType, primary } of itemTypeSchema(itemType)
      .creatorTypes) {
      itemTypeCreatorTypes.push({
        itemTypeID: id,
        creatorTypeID: creatorTypeNames.id(creatorType),
        primaryField: primary === true ? 1 : 0,
      });
    }

    for (const [nativeField, value] of Object.entries(item)) {
      if (nativeField === "itemType" || nativeField === "creators") continue;
      const field = storedField(itemType, nativeField);
      itemData.push({
        itemID: id,
        fieldID: fieldNames.id(field),
        valueID: values.id(storedValue(field, value)),
      });
    }

    item.creators?.forEach((creator, orderIndex) => {
      const creatorID = creators.length + 1;
      creators.push({
        creatorID,
        firstName: creator.firstName ?? null,
        lastName: creator.lastName ?? null,
        fieldMode: creator.fieldMode ?? 0,
      });
      itemCreators.push({
        itemID: id,
        creatorID,
        creatorTypeID: creatorTypeNames.id(creator.creatorType),
        orderIndex,
      });
    });
  }

  const tables: Readonly<Record<string, readonly Row[]>> = {
    libraries: [{ libraryID: USER_LIBRARY_ID, type: "user" }],
    itemTypes,
    items,
    creatorTypes: creatorTypeNames.rows((creatorType, creatorTypeID) => ({
      creatorTypeID,
      creatorType,
    })),
    itemTypeCreatorTypes,
    creators,
    itemCreators,
    fieldsCombined: fieldNames.rows((fieldName, fieldID) => ({
      fieldID,
      fieldName,
      custom: 0,
    })),
    itemDataValues: values.rows((value, valueID) => ({ valueID, value })),
    itemData,
  };
  for (const [table, rows] of Object.entries(tables))
    insertRows(sqlite, table, rows);
}

const itemTypeSchemas = new Map(
  schemaItemTypes.map((itemType) => [itemType.itemType, itemType]),
);

function itemTypeSchema(itemType: string): SchemaItemType {
  const schema = itemTypeSchemas.get(itemType);
  if (!schema) {
    throw new Error(
      `Schema ${zoteroSchema.version} has no item type "${itemType}"`,
    );
  }
  return schema;
}

function storedField(itemType: string, nativeField: string): string {
  const { fields } = itemTypeSchema(itemType);
  if (fields.some(({ field }) => field === nativeField)) return nativeField;
  const specific = fields.find(({ baseField }) => baseField === nativeField);
  if (specific) return specific.field;
  throw new Error(
    `Schema ${zoteroSchema.version} has no field "${nativeField}" on item type "${itemType}"`,
  );
}

function storedValue(field: string, value: unknown): string {
  const text = String(value);
  if (field === "accessDate") return sqlTimestamp(text);
  return ZOTERO_DATE_FIELDS.some((dateField) => dateField === field)
    ? multipartDate(text)
    : text;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function multipartDate(value: string): string {
  if (!ISO_DATE_RE.test(value)) {
    throw new Error(
      `The corpus adapter converts ISO calendar days only; got "${value}"`,
    );
  }
  return `${value} ${value}`;
}

function sqlTimestamp(value: string): string {
  return Temporal.Instant.from(value)
    .toString({ smallestUnit: "second" })
    .slice(0, -1)
    .replace("T", " ");
}
