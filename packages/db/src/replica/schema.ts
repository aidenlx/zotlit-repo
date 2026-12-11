export const REPLICA_SCHEMA_VERSIONS = {
  userdata: 131,
  compatibility: 9,
} as const;

export const REPLICA_TABLE_DDL: readonly string[] = [
  "create table charsets (charsetID integer primary key, charset text unique)",
  "create table itemTypes (itemTypeID integer primary key, typeName text, templateItemTypeID int, display int default 1)",
  "create table itemTypesCombined (itemTypeID int not null, typeName text not null, display int default 1 not null, custom int not null, primary key (itemTypeID))",
  "create table fieldsCombined (fieldID int not null, fieldName text not null, label text, fieldFormatID int, custom int not null, primary key (fieldID))",
  "create table baseFieldMappingsCombined (itemTypeID int, baseFieldID int, fieldID int, primary key (itemTypeID, baseFieldID, fieldID))",
  "create table creatorTypes (creatorTypeID integer primary key, creatorType text)",
  "create table itemTypeCreatorTypes (itemTypeID int, creatorTypeID int, primaryField int, primary key (itemTypeID, creatorTypeID))",
  "create table version (schema text primary key, version int not null)",
  "create table settings (setting text, key text, value, primary key (setting, key))",
  "create table libraries (libraryID integer primary key, type text not null, editable int not null, filesEditable int not null, version int not null default 0, clientVersion int not null default 0, storageVersion int not null default 0, lastSync int not null default 0, archived int not null default 0, isAdmin int not null default 0)",
  "create table users (userID integer primary key, name text not null)",
  "create table groups (groupID integer primary key, libraryID int not null unique, name text not null, description text not null, version int not null)",
  "create table items (itemID integer primary key, itemTypeID int not null, dateAdded timestamp not null, dateModified timestamp not null, clientDateModified timestamp not null, libraryID int not null, key text not null, version int not null default 0, clientVersion int not null default 0, synced int not null default 0, unique (libraryID, key))",
  "create table groupItems (itemID integer primary key, createdByUserID int, lastModifiedByUserID int)",
  "create table deletedItems (itemID integer primary key, dateDeleted not null)",
  "create table itemDataValues (valueID integer primary key, value)",
  "create table itemData (itemID int not null, fieldID int not null, valueID int not null, primary key (itemID, fieldID)) without rowid",
  "create table itemNotes (itemID integer primary key, parentItemID int, note text, title text)",
  "create table itemAttachments (itemID integer primary key, parentItemID int, linkMode int, contentType text, charsetID int, path text, syncState int default 0, storageModTime int, storageHash text, lastProcessedModificationTime int, lastRead int)",
  "create table itemAnnotations (itemID integer primary key, parentItemID int not null, type integer not null, authorName text, text text, textNormalized text, comment text, commentNormalized text, color text, pageLabel text, sortIndex text not null, position text not null, isExternal int not null)",
  "create table tags (tagID integer primary key, name text not null unique, nameNormalized text)",
  "create table itemTags (itemID int not null, tagID int not null, type int not null, primary key (itemID, tagID)) without rowid",
  "create table creators (creatorID integer primary key, firstName text, lastName text, fieldMode int, firstNameNormalized text, lastNameNormalized text)",
  "create table itemCreators (itemID int not null, creatorID int not null, creatorTypeID int not null default 1, orderIndex int not null default 0, primary key (itemID, orderIndex)) without rowid",
  "create table relationPredicates (predicateID integer primary key, predicate text unique)",
  "create table itemRelations (itemID int not null, predicateID int not null, object text not null, primary key (itemID, predicateID, object)) without rowid",
  "create table collections (collectionID integer primary key, collectionName text not null, parentCollectionID int default null, clientDateModified timestamp not null, libraryID int not null, key text not null, version int not null default 0, clientVersion int not null default 0, synced int not null default 0, unique (libraryID, key))",
  "create table deletedCollections (collectionID integer primary key, dateDeleted not null)",
  "create table collectionItems (collectionID int not null, itemID int not null, orderIndex int not null default 0, primary key (collectionID, itemID)) without rowid",
];

const VALUE_INDEX_DDL = [
  "create index if not exists itemDataValuesKey on itemDataValues (case typeof(value) when 'text' then substr(value, 1, 64) else value end)",
  "create index if not exists itemData_valueID on itemData (valueID)",
];

const MEMBER_INDEX_DDL = [
  "create index if not exists collectionItems_itemID on collectionItems (itemID)",
  "create index if not exists replicaCollectionOrder on collectionItems (collectionID, orderIndex)",
];

export const REPLICA_TABLE_INDEX_DDL: readonly string[] = [
  ...VALUE_INDEX_DDL,
  ...MEMBER_INDEX_DDL,
];

export const REPLICA_INDEX_DDL: readonly string[] = [
  ...VALUE_INDEX_DDL,
  "create index if not exists itemNotes_parentItemID on itemNotes (parentItemID)",
  "create index if not exists itemAttachments_parentItemID on itemAttachments (parentItemID)",
  "create index if not exists itemAnnotations_parentItemID on itemAnnotations (parentItemID)",
  "create index if not exists itemTags_tagID on itemTags (tagID)",
  ...MEMBER_INDEX_DDL,
  "create index if not exists collections_parentCollectionID on collections (parentCollectionID)",
];

export const REPLICA_CHARSETS: readonly (readonly [number, string])[] = [
  [1, "utf-8"],
  [2, "big5"],
  [3, "euc-jp"],
  [4, "euc-kr"],
  [5, "gb18030"],
  [6, "gbk"],
  [7, "ibm866"],
  [8, "iso-2022-jp"],
  [9, "iso-8859-2"],
  [10, "iso-8859-3"],
  [11, "iso-8859-4"],
  [12, "iso-8859-5"],
  [13, "iso-8859-6"],
  [14, "iso-8859-7"],
  [15, "iso-8859-8"],
  [16, "iso-8859-8-i"],
  [17, "iso-8859-10"],
  [18, "iso-8859-13"],
  [19, "iso-8859-14"],
  [20, "iso-8859-15"],
  [21, "iso-8859-16"],
  [22, "koi8-r"],
  [23, "koi8-u"],
  [24, "macintosh"],
  [25, "replacement"],
  [26, "shift_jis"],
  [27, "utf-16be"],
  [28, "utf-16le"],
  [29, "windows-874"],
  [30, "windows-1250"],
  [31, "windows-1251"],
  [32, "windows-1252"],
  [33, "windows-1253"],
  [34, "windows-1254"],
  [35, "windows-1255"],
  [36, "windows-1256"],
  [37, "windows-1257"],
  [38, "windows-1258"],
  [39, "x-mac-cyrillic"],
  [40, "x-user-defined"],
];
