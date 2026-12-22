// Product code reads each of these inside this package. The tests of other
// packages read them here, so the index files hold only what products read.
export { ITEM_QUERY_READERS, type StatementRun } from "#item-query/database.ts";
export { INDEXED_FIELD_NAMES } from "#queries/index-items.ts";
export type { BaseItem } from "#queries/items.ts";
export { closeBuild, MEMBER_RANGE, SEARCH_RANGE } from "#replica/close.ts";
export { writeReplicaAccount } from "#replica/create.ts";
export { findLibraryID } from "#replica/libraries.ts";
export { hasTable } from "#search/index-tables.ts";
export {
  writePendingSearchRecords,
  writeSearchRecords,
} from "#search/records.ts";
export { UNIT_INDEX_VERSION, UNIT_RANGE } from "#search/units.ts";
