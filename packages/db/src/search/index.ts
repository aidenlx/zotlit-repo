export {
  createReplicaSearchTables,
  createSearchIndex,
  searchIndexPending,
  searchSizes,
  type SearchSizes,
} from "./index-tables.ts";
export {
  followLocalSearchIndex,
  localSearchPragmas,
  readLocalSearchRecords,
  writeLocalSearchStep,
  type LocalSearchFollow,
  type LocalSearchSource,
} from "./local-index.ts";
export {
  countPendingSearchRecords,
  hasSearchRecords,
  writePendingSearchRecords,
  writeSearchRecords,
} from "./records.ts";
export {
  hasTermWithPrefix,
  nearTerms,
  searchByCitationKeyPrefix,
  searchByZoteroKey,
  searchLibraryGroups,
  searchNewest,
  searchNewestWindow,
  searchRanked,
  searchRankedWindow,
  searchRecent,
  searchRecentByKey,
  searchTokens,
  titleHighlights,
  type NewestPosition,
  type NewestWindow,
  type NewestWindowRows,
  type RankWindow,
  type RecentRow,
  type SearchRow,
  type SearchScope,
  type SearchToken,
} from "./statements.ts";
