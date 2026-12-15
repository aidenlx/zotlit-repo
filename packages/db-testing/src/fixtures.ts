import type { DatabaseSync, StatementSync } from "node:sqlite";

export function createFixtureSchema(db: { exec(sql: string): void }): void {
  db.exec(`savepoint fixture_schema; ${FIXTURE_DDL} release fixture_schema;`);
}

export function countStatements(sqlite: DatabaseSync): () => number {
  let count = 0;
  const prepare = sqlite.prepare.bind(sqlite);
  sqlite.prepare = (source: string) => {
    const statement: StatementSync = prepare(source);
    for (const method of ["all", "get", "run", "iterate"] as const) {
      const call = statement[method].bind(statement) as (
        ...args: unknown[]
      ) => never;
      statement[method] = ((...args: unknown[]) => {
        count += 1;
        return call(...args);
      }) as never;
    }
    return statement;
  };
  return () => count;
}

export function countCompiles(sqlite: DatabaseSync): () => number {
  let count = 0;
  const prepare = sqlite.prepare.bind(sqlite);
  sqlite.prepare = (source: string) => {
    count += 1;
    return prepare(source);
  };
  return () => count;
}

const FIXTURE_DDL = `
  create table libraries (
    libraryID integer primary key,
    type text not null,
    editable integer not null default 1,
    filesEditable integer not null default 1,
    version integer not null default 0,
    clientVersion integer not null default 0,
    storageVersion integer not null default 0,
    lastSync integer not null default 0,
    archived integer not null default 0,
    isAdmin integer not null default 0
  );
  create table groups (
    groupID integer primary key,
    libraryID integer not null,
    name text not null default '',
    description text not null default '',
    version integer not null default 0
  );
  create unique index groups_libraryID on groups(libraryID);
  create table users (
    userID integer primary key,
    name text not null default ''
  );
  create table groupItems (
    itemID integer primary key,
    createdByUserID integer,
    lastModifiedByUserID integer
  );
  create table itemTypes (
    itemTypeID integer primary key,
    typeName text,
    templateItemTypeID integer,
    display integer
  );
  create view itemTypesCombined as
    select itemTypeID, typeName, display, 0 as custom from itemTypes;
  create table items (
    itemID integer primary key,
    itemTypeID integer not null default 0,
    dateAdded text not null default '',
    dateModified text not null default '',
    clientDateModified text not null default '',
    libraryID integer not null,
    key text not null,
    version integer not null default 0,
    clientVersion integer not null default 0,
    synced integer not null default 0,
    unique (libraryID, key)
  );
  create index items_synced on items(synced);
  create table deletedItems (
    itemID integer primary key,
    dateDeleted text not null default ''
  );
  create index deletedItems_dateDeleted on deletedItems(dateDeleted);
  create table fieldsCombined (
    fieldID integer primary key,
    fieldName text not null,
    label text,
    fieldFormatID integer,
    custom integer not null default 0
  );
  create table baseFieldMappingsCombined (
    itemTypeID integer not null,
    baseFieldID integer not null,
    fieldID integer not null,
    primary key (itemTypeID, baseFieldID, fieldID)
  );
  create index baseFieldMappingsCombined_baseFieldID on baseFieldMappingsCombined(baseFieldID);
  create index baseFieldMappingsCombined_fieldID on baseFieldMappingsCombined(fieldID);
  create table itemData (
    itemID integer,
    fieldID integer,
    valueID integer,
    primary key (itemID, fieldID)
  );
  create index itemData_fieldID on itemData(fieldID);
  create index itemData_valueID on itemData(valueID);
  create table itemDataValues (
    valueID integer primary key,
    value text
  );
  create index itemDataValues_value on itemDataValues(value);
  create table creators (
    creatorID integer primary key,
    firstName text,
    lastName text,
    fieldMode integer
  );
  create index creators_name on creators(lastName, firstName, fieldMode);
  create table creatorTypes (
    creatorTypeID integer primary key,
    creatorType text
  );
  create table itemCreators (
    itemID integer not null,
    creatorID integer not null,
    creatorTypeID integer not null,
    orderIndex integer not null default 0
  );
  create unique index itemCreators_creator on itemCreators(itemID, creatorID, creatorTypeID, orderIndex);
  create unique index itemCreators_order on itemCreators(itemID, orderIndex);
  create index itemCreators_creatorTypeID on itemCreators(creatorTypeID);
  create table itemTypeCreatorTypes (
    itemTypeID integer not null,
    creatorTypeID integer not null,
    primaryField integer,
    primary key (itemTypeID, creatorTypeID)
  );
  create index itemTypeCreatorTypes_creatorTypeID on itemTypeCreatorTypes(creatorTypeID);
  create table itemAttachments (
    itemID integer primary key,
    parentItemID integer,
    linkMode integer,
    contentType text,
    charsetID integer,
    path text,
    syncState integer default 0,
    storageModTime integer,
    storageHash text,
    lastProcessedModificationTime integer,
    lastRead integer
  );
  create index itemAttachments_parentItemID on itemAttachments(parentItemID);
  create index itemAttachments_charsetID on itemAttachments(charsetID);
  create index itemAttachments_contentType on itemAttachments(contentType);
  create index itemAttachments_syncState on itemAttachments(syncState);
  create index itemAttachments_lastProcessedModificationTime on itemAttachments(lastProcessedModificationTime);
  create index itemAttachments_lastRead on itemAttachments(lastRead);
  create table itemAnnotations (
    itemID integer primary key,
    parentItemID integer not null,
    type integer not null,
    authorName text,
    text text,
    comment text,
    color text,
    pageLabel text,
    sortIndex text not null default '',
    position text not null default '',
    isExternal integer not null default 0
  );
  create index itemAnnotations_parentItemID on itemAnnotations(parentItemID);
  create table itemNotes (
    itemID integer primary key,
    parentItemID integer,
    note text,
    title text
  );
  create index itemNotes_parentItemID on itemNotes(parentItemID);
  create table tags (
    tagID integer primary key,
    name text not null
  );
  create unique index tags_name on tags(name);
  create table itemTags (
    itemID integer not null,
    tagID integer not null,
    type integer not null default 0,
    primary key (itemID, tagID)
  );
  create index itemTags_tagID on itemTags(tagID);
  create table relationPredicates (
    predicateID integer primary key,
    predicate text
  );
  create unique index relationPredicates_predicate on relationPredicates(predicate);
  create table itemRelations (
    itemID integer not null,
    predicateID integer not null,
    object text not null,
    primary key (itemID, predicateID, object)
  );
  create index itemRelations_predicateID on itemRelations(predicateID);
  create index itemRelations_object on itemRelations(object);
  create table collections (
    collectionID integer primary key,
    collectionName text not null,
    parentCollectionID integer,
    libraryID integer not null,
    key text not null
  );
  create unique index collections_key on collections(libraryID, key);
  create table deletedCollections (
    collectionID integer primary key,
    dateDeleted text not null default ''
  );
  create index deletedCollections_dateDeleted on deletedCollections(dateDeleted);
  create table collectionItems (
    collectionID integer not null,
    itemID integer not null,
    orderIndex integer not null default 0,
    primary key (collectionID, itemID)
  );
  create index collectionItems_itemID on collectionItems(itemID);
  create table settings (
    setting text,
    key text,
    value,
    primary key (setting, key)
  );
  create table version (
    schema text primary key,
    version integer not null
  );
`;

export function rowInstant(iso: string): Temporal.Instant {
  return Temporal.Instant.from(iso);
}
