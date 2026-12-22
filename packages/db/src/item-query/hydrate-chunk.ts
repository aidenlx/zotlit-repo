import type { CreatorFieldMode } from "#lib/zt-creator.ts";
import type { TagType } from "#lib/zt-tag.ts";
import type { BaseFieldTable } from "#queries/_base-fields.ts";
import { Effect } from "effect";

import { cannotFail } from "@zotlit/shared/cannot-fail";

import type { CollectionPaths } from "./collection-paths.ts";
import type { ItemQueryDatabase, ItemQueryReaderError } from "./database.ts";
import { readRows } from "./database.ts";
import { baseFieldNames } from "./sql/baseFieldNames.sql";
import { fieldNames } from "./sql/fieldNames.sql";
import { fieldValues } from "./sql/fieldValues.sql";
import { itemCollections } from "./sql/itemCollections.sql";
import { itemCreators } from "./sql/itemCreators.sql";
import { itemTags } from "./sql/itemTags.sql";

import { buildTable } from "#queries/_base-fields.ts";
import { jsonList } from "#queries/_shared.ts";

export const HYDRATE_CHUNK_SIZE = 250;

export interface FieldVocabulary {
  readonly customFieldNames: readonly string[];
  readonly fieldIDsOf: (name: string) => readonly number[];
  /** The base-field table of one built-in field name. */
  readonly tableOf: (name: string) => BaseFieldTable<string>;
  readonly builtInID: ReadonlyMap<string, number>;
  readonly customID: ReadonlyMap<string, number>;
}

export interface HydrateFields {
  readonly builtIn: readonly string[];
  readonly custom: readonly string[];
}

export type HydrateRelation = "creators" | "tags" | "collections";

export interface HydratedCreator {
  readonly firstName: string;
  readonly lastName: string;
  readonly fieldMode: CreatorFieldMode;
  readonly creatorType: string;
  readonly primary: boolean;
}

export interface HydratedTag {
  readonly name: string;
  readonly type: TagType;
}

export interface HydratedItem {
  readonly fields: ReadonlyMap<string, string>;
  readonly custom: ReadonlyMap<string, string>;
  readonly creators?: readonly HydratedCreator[];
  readonly tags?: readonly HydratedTag[];
  readonly collections?: readonly (readonly string[])[];
}

export const readFieldVocabulary: Effect.Effect<
  FieldVocabulary,
  ItemQueryReaderError,
  ItemQueryDatabase
> = Effect.gen(function* () {
  const fields = yield* readRows("field-vocabulary", fieldNames());
  const mappings = yield* readRows("field-vocabulary", baseFieldNames());
  return yield* Effect.sync(() => {
    const builtIn = fields.filter((row) => row.custom === 0);
    const custom = fields.filter((row) => row.custom !== 0);
    const tables = new Map<string, BaseFieldTable<string>>();
    const tableOf = (name: string) => {
      let table = tables.get(name);
      if (!table) {
        table = buildTable(
          builtIn,
          mappings
            .filter((row) => row.baseFieldName === name)
            .map((row) => ({
              itemTypeID: row.itemTypeID,
              fieldID: row.fieldID,
              baseField: { fieldName: name },
            })),
          [name],
        );
        tables.set(name, table);
      }
      return table;
    };
    return {
      customFieldNames: custom.map((row) => row.fieldName),
      fieldIDsOf: (name: string) => tableOf(name).fieldIDs,
      builtInID: new Map(builtIn.map((row) => [row.fieldName, row.fieldID])),
      customID: new Map(custom.map((row) => [row.fieldName, row.fieldID])),
      tableOf,
    };
  });
});

const NO_CUSTOM_FIELDS: ReadonlyMap<string, string> = new Map();

interface LoadingItem {
  fields: Map<string, string>;
  custom: ReadonlyMap<string, string>;
  creators?: HydratedCreator[];
  tags?: HydratedTag[];
  collections?: (readonly string[])[];
}

export function readHydrateChunk(chunk: {
  vocabulary: FieldVocabulary;
  itemIDs: readonly number[];
  fields: HydrateFields;
  relations?: readonly HydrateRelation[];
  collectionPaths?: CollectionPaths;
}): Effect.Effect<
  ReadonlyMap<number, HydratedItem>,
  ItemQueryReaderError,
  ItemQueryDatabase
> {
  const { vocabulary, itemIDs, fields, relations = [] } = chunk;
  if (itemIDs.length > HYDRATE_CHUNK_SIZE) {
    return cannotFail(
      `Item Query hydrates Items in chunks of at most ${HYDRATE_CHUNK_SIZE} Items`,
      new RangeError(
        `A hydrate chunk holds at most ${HYDRATE_CHUNK_SIZE} Items, not ${itemIDs.length}.`,
      ),
    );
  }
  return Effect.gen(function* () {
    const result = new Map<number, LoadingItem>();
    const customValues = new Map<number, Map<string, string>>();
    for (const id of itemIDs) {
      let custom = NO_CUSTOM_FIELDS;
      if (fields.custom.length > 0) {
        const values = new Map<string, string>();
        customValues.set(id, values);
        custom = values;
      }
      const item: LoadingItem = { fields: new Map(), custom };
      if (relations.includes("creators")) item.creators = [];
      if (relations.includes("tags")) item.tags = [];
      if (relations.includes("collections")) item.collections = [];
      result.set(id, item);
    }
    if (itemIDs.length === 0) return result;
    const chunkIDs = { itemIDs: jsonList(itemIDs) };

    const tables = fields.builtIn.map(
      (name) => [name, vocabulary.tableOf(name)] as const,
    );
    const customByID = new Map<number, string>();
    for (const name of fields.custom) {
      const id = vocabulary.customID.get(name);
      if (id !== undefined) customByID.set(id, name);
    }
    const fieldIDs = new Set<number>(customByID.keys());
    for (const [, table] of tables) {
      for (const id of table.fieldIDs) fieldIDs.add(id);
    }
    if (fieldIDs.size > 0) {
      const rows = yield* readRows(
        "hydrate-chunk",
        fieldValues({ ...chunkIDs, fieldIDs: jsonList([...fieldIDs]) }),
      );
      yield* Effect.sync(() => {
        for (const row of rows) {
          const item = result.get(row.itemID);
          if (!item || row.value === null) continue;
          const value = String(row.value);
          const custom = customByID.get(row.fieldID);
          if (custom !== undefined)
            customValues.get(row.itemID)!.set(custom, value);
          for (const [name, table] of tables) {
            if (table.resolve(row.itemTypeID, row.fieldID) !== name) continue;
            const isOwnField = vocabulary.builtInID.get(name) === row.fieldID;
            if (isOwnField && item.fields.has(name)) continue;
            item.fields.set(name, value);
          }
        }
      });
    }

    if (relations.includes("creators")) {
      const rows = yield* readRows("hydrate-chunk", itemCreators(chunkIDs));
      yield* Effect.sync(() => {
        for (const { itemID, ...creator } of rows) {
          result.get(itemID)?.creators?.push({
            firstName: creator.firstName ?? "",
            lastName: creator.lastName ?? "",
            fieldMode: creator.fieldMode ?? 0,
            creatorType: creator.creatorType ?? "",
            primary: creator.isPrimary === 1,
          });
        }
      });
    }

    if (relations.includes("tags")) {
      const rows = yield* readRows("hydrate-chunk", itemTags(chunkIDs));
      yield* Effect.sync(() => {
        for (const { itemID, name, type } of rows) {
          result.get(itemID)?.tags?.push({ name, type });
        }
      });
    }

    if (relations.includes("collections")) {
      const paths = chunk.collectionPaths;
      if (!paths) {
        return yield* cannotFail(
          "A caller that loads collections passes the Collection paths",
          new TypeError("Loading collections needs the Collection paths."),
        );
      }
      const rows = yield* readRows("hydrate-chunk", itemCollections(chunkIDs));
      yield* Effect.sync(() => {
        for (const { itemID, collectionID } of rows) {
          const path = paths.get(collectionID);
          if (path) result.get(itemID)?.collections?.push(path);
        }
      });
    }

    return result;
  });
}
