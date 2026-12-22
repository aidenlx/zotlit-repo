import type { ZoteroDatabase } from "#client/database.ts";

import { ZOTERO_VOCABULARY } from "@zotlit/zotero-types/vocabulary";
import type { ZoteroVocabulary } from "@zotlit/zotero-types/vocabulary";

import { vocabularyNames } from "./sql/vocabularyNames.sql";
import { writeBaseFields } from "./sql/writeBaseFields.sql";
import { writeCombinedItemType } from "./sql/writeCombinedItemType.sql";
import { writeCreatorTypes } from "./sql/writeCreatorTypes.sql";
import { writeFields } from "./sql/writeFields.sql";
import { writeItemType } from "./sql/writeItemType.sql";
import { writeItemTypeCreators } from "./sql/writeItemTypeCreators.sql";
export function writeVocabulary(
  db: ZoteroDatabase,
  vocabulary: ZoteroVocabulary = ZOTERO_VOCABULARY,
): void {
  const fieldIDs = new Map<string, number>();
  const creatorTypeIDs = new Map<string, number>();
  for (const { fields, creatorTypes } of vocabulary.itemTypes) {
    for (const { field, baseField } of fields) {
      for (const name of baseField ? [field, baseField] : [field]) {
        if (!fieldIDs.has(name)) fieldIDs.set(name, fieldIDs.size + 1);
      }
    }
    for (const { creatorType } of creatorTypes) {
      if (!creatorTypeIDs.has(creatorType)) {
        creatorTypeIDs.set(creatorType, creatorTypeIDs.size + 1);
      }
    }
  }
  db.run(writeFields({ rows: JSON.stringify([...fieldIDs]) }));
  db.run(writeCreatorTypes({ rows: JSON.stringify([...creatorTypeIDs]) }));
  for (const [
    index,
    { itemType, fields, creatorTypes },
  ] of vocabulary.itemTypes.entries()) {
    const itemTypeID = index + 1;
    db.run(writeItemType({ itemTypeID, name: itemType }));
    db.run(writeCombinedItemType({ itemTypeID, name: itemType }));
    db.run(
      writeBaseFields({
        itemTypeID,
        rows: JSON.stringify(
          fields.flatMap(({ field, baseField }) =>
            baseField ? [[fieldIDs.get(baseField), fieldIDs.get(field)]] : [],
          ),
        ),
      }),
    );
    db.run(
      writeItemTypeCreators({
        itemTypeID,
        rows: JSON.stringify(
          creatorTypes.map(({ creatorType, primary }) => [
            creatorTypeIDs.get(creatorType),
            primary ? 1 : 0,
          ]),
        ),
      }),
    );
  }
}

export interface ReplicaVocabulary {
  itemTypeID(name: string): number | undefined;
  creatorTypeID(name: string): number | undefined;
  creatorTypeForItem(
    itemType: string,
    creatorType: string,
  ): { id: number; valid: boolean } | undefined;
  fieldForType(
    itemType: string,
    field: string,
  ): { id: number; name: string } | undefined;
  isField(field: string): boolean;
  isDateField(field: string): boolean;
}

const vocabularies = new WeakMap<ZoteroDatabase, ReplicaVocabulary>();

export function readVocabulary(
  db: ZoteroDatabase,
  vocabulary: ZoteroVocabulary = ZOTERO_VOCABULARY,
): ReplicaVocabulary {
  const known = vocabularies.get(db);
  if (known) return known;
  const names = Map.groupBy(db.all(vocabularyNames()), ({ kind }) => kind);
  const idsOf = (kind: "itemType" | "field" | "creatorType") =>
    new Map(names.get(kind)?.map(({ name, id }) => [name, id]));
  const itemTypeIDs = idsOf("itemType");
  const fieldIDs = idsOf("field");
  const creatorTypeIDs = idsOf("creatorType");

  const typeCreators = new Map<
    string,
    { names: Set<string>; primary: string | undefined }
  >();
  for (const { itemType, creatorTypes } of vocabulary.itemTypes) {
    typeCreators.set(itemType, {
      names: new Set(creatorTypes.map((type) => type.creatorType)),
      primary: creatorTypes.find((type) => type.primary)?.creatorType,
    });
  }
  const typeFields = new Map<string, Map<string, string>>();
  for (const { itemType, fields } of vocabulary.itemTypes) {
    const byName = new Map<string, string>();
    for (const { field, baseField } of fields) {
      byName.set(field, field);
      if (baseField) byName.set(baseField, field);
    }
    typeFields.set(itemType, byName);
  }
  const dateFields = new Set(vocabulary.dateFields);
  const allFields = new Set(
    [...typeFields.values()].flatMap((m) => [...m.keys()]),
  );

  const model: ReplicaVocabulary = {
    itemTypeID: (name) => itemTypeIDs.get(name),
    creatorTypeID: (name) => creatorTypeIDs.get(name),
    creatorTypeForItem: (itemType, creatorType) => {
      const types = typeCreators.get(itemType);
      if (types?.names.has(creatorType)) {
        const id = creatorTypeIDs.get(creatorType);
        if (id !== undefined) return { id, valid: true };
      }
      const id =
        types?.primary === undefined
          ? undefined
          : creatorTypeIDs.get(types.primary);
      return id === undefined ? undefined : { id, valid: false };
    },
    fieldForType: (itemType, field) => {
      const name = typeFields.get(itemType)?.get(field);
      const id = name === undefined ? undefined : fieldIDs.get(name);
      return id === undefined || name === undefined ? undefined : { id, name };
    },
    isField: (field) => allFields.has(field),
    isDateField: (field) => dateFields.has(field),
  };
  vocabularies.set(db, model);
  return model;
}
