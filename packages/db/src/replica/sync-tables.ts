export const SYNC_TABLES = [
  "replicaSyncAccount",
  "replicaSyncLibraries",
  "replicaSyncSettings",
  "replicaSyncMeta",
  "replicaSyncReadTimes",
  "replicaPending",
  "replicaSkipped",
  "replicaInbox",
  "replicaFileSizes",
] as const;

export const BUILD_TABLES = [
  "replicaBuildSearch",
  "replicaBuildMembers",
  "replicaBuildActivity",
  "replicaBuildHolders",
] as const;

export const SYNC_DDL: readonly string[] = [
  `create table replicaSyncAccount (
    account integer primary key check (account = 1),
    userID integer not null,
    username text not null)`,
  `create table replicaSyncLibraries (
    libraryType text not null check (libraryType in ('user', 'group')),
    remoteID integer not null,
    state text not null check (state in ('idle', 'downloading', 'complete')),
    sinceVersion integer not null default 0,
    targetVersion integer,
    notesAccess integer,
    targetNotesAccess integer,
    lastSync integer,
    primary key (libraryType, remoteID)) without rowid`,
  `create table replicaSyncSettings (
    libraryType text not null,
    remoteID integer not null,
    key text not null,
    value integer,
    primary key (libraryType, remoteID, key)) without rowid`,
  `create table replicaSyncMeta (
    key text primary key,
    value text not null) without rowid`,
  `create table replicaSyncReadTimes (
    key text primary key,
    lastRead integer not null) without rowid`,
  `create table replicaPending (
    libraryID integer not null,
    objectType text not null check (objectType in ('collection', 'item')),
    key text not null,
    parentKey text not null,
    json text,
    primary key (libraryID, objectType, key)) without rowid`,
  "create index replicaPendingParent on replicaPending (libraryID, objectType, parentKey)",
  `create table replicaSkipped (
    libraryID integer not null,
    key text not null,
    version integer not null,
    vocabularyVersion integer not null,
    reason text not null,
    primary key (libraryID, key)) without rowid`,
  `create table replicaInbox (
    seq integer primary key,
    libraryType text not null,
    remoteID integer not null,
    list text not null check (list in ('collections', 'items', 'deletedItems', 'deletedCollections')),
    json text not null)`,
  "create index replicaInboxLibrary on replicaInbox (libraryType, remoteID, seq)",
  `create table replicaFileSizes (
    itemID integer primary key,
    size integer not null)`,
];

export const BUILD_DDL: readonly string[] = [
  `create table replicaBuildSearch (
    itemID integer primary key,
    libraryID integer not null,
    key text not null,
    title text not null,
    shortTitle text not null,
    creators text not null,
    venue text,
    year text,
    citationKey text not null,
    modified text not null)`,
  `create table replicaBuildMembers (
    seq integer primary key,
    itemID integer not null,
    collectionID integer not null)`,
];

export const BUILD_ACTIVITY_DDL: readonly string[] = [
  "create table replicaBuildActivity (parentItemID integer not null, activity integer not null)",
  "create table replicaBuildHolders (attachmentID integer not null, activity integer not null)",
];
