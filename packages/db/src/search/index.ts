export {
  createReplicaSearchTables,
  searchSizes,
  storedReplicaItemIndex,
} from "./index-tables.ts";
export {
  followLocalSearchIndex,
  localSearchPragmas,
  readLocalSearchRecords,
  writeLocalSearchStep,
  writeLocalUnitStep,
  type LocalSearchFollow,
  type LocalSearchSource,
} from "./local-index.ts";
export {
  createUnitIndex,
  isUnitIndexCurrent,
  markStaleUnitIndex,
  writeUnitStep,
} from "./units.ts";
export {
  boundedPhrase,
  isBroadWord,
  joinedForm,
  phraseForms,
  readUnitIndexMeta,
  unitBuildProgress,
  unitMatch,
  unitQuery,
  unitSetRanks,
  unitsOfPapers,
  unitTermText,
  unitTokens,
  unitWindowRanks,
  unitWindowRows,
  wholeWordMatch,
  type UnitQuery,
  type UnitRank,
  type UnitRow,
  type UnitWindowRanks,
} from "./unit-search.ts";
export { type HitCondition } from "./hit-condition.ts";
export { unitMarks, unitTextLengths, type MarkUnit } from "./unit-marks.ts";
export {
  finishReplicaSearchIndex,
  queueReplicaSearchRange,
  replicaItemIndexBuild,
  replicaSearchProgress,
  startReplicaItemIndexStep,
} from "./replica-index.ts";
export { writePendingItemRecords } from "./records.ts";
export {
  hasTermWithPrefix,
  itemSetRanks,
  itemWindowRanks,
  itemWindowRows,
  nearTerms,
  newestPapers,
  papersWithCreators,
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
  searchHighlights,
  type FieldMatch,
  type ItemRank,
  type ItemWindowRow,
  type RecentRow,
  type SearchRow,
  type SearchScope,
  type SearchToken,
} from "./statements.ts";
