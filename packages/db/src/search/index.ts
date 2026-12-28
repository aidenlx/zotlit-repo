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
  insideMatch,
  insideUnits,
  isBroadWord,
  joinedForm,
  phraseForms,
  readUnitIndexMeta,
  unitBuildProgress,
  unitMatch,
  unitQuery,
  unitSetRanks,
  unitItemIDsOfPapers,
  unitTermText,
  unitTokens,
  unitWindowRanks,
  unitWindowRows,
  wholeWordQuery,
  type InsideMatch,
  type UnitQuery,
} from "./unit-search.ts";
export { type HitCondition } from "./hit-condition.ts";
export { PAGE_TEXTS, PAPER_TEXTS, UNIT_TEXTS } from "./text-index.ts";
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
  insideItems,
  insideTitles,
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
  type ItemWindowRanks,
  type ItemWindowRow,
  type RecentRow,
  type SearchHighlightWords,
  type SearchRow,
  type SearchScope,
  type SearchToken,
  type TitledRow,
} from "./statements.ts";
