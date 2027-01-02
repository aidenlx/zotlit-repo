export {
  type FilterType,
  type ItemQuerySchema,
  type JsonType,
  type SchemaCapabilities,
  type SchemaCustomField,
  type SchemaField,
  type SchemaFunction,
  type SchemaMethod,
  type SchemaParameter,
  type SchemaProperty,
} from "./describe-item-query.ts";
export { describeQueryCustomFields } from "./describe-query-custom-fields.ts";
export {
  parameterTexts,
  parameterTypeText,
  resultText,
  signatureText,
  type ParameterText,
  type SignatureShape,
} from "@zotlit/shared/query-signature";
export {
  GLOBAL_FUNCTIONS,
  IF_FUNCTION,
  METHOD_ENTRIES,
  PROPERTY_ENTRIES,
  parameterAt,
  type FunctionDefinition,
  type FunctionParameter,
  type ParameterType,
  type PropertyDefinition,
} from "./filter-functions.ts";
export type { FilterValueType } from "./filter-values.ts";
export { PROGRAM_LIMIT as REGEXP_PROGRAM_LIMIT } from "./linear-regexp.ts";
export { cellProperties } from "./cell-properties.ts";
export { fieldSearchTerms, matchesSearchTerm } from "./field-search-terms.ts";
export {
  AttachmentFileResolver,
  type QueryDataset,
  type ResolveAttachmentFile,
} from "./dataset.ts";
export { ITEMS } from "./query-items.ts";
export {
  countAtLeast,
  foundNothing,
  matchesOfHit,
  ItemQuerySearch,
  NO_PDF_TEXT,
  noCitations,
  paperOfItems,
  PAGE_KIND,
  SEARCH_KINDS,
  searchIndexes,
} from "./search.ts";
export {
  isCitationKey,
  type CitationKey,
  type CitationTerm,
} from "./citation-conditions.ts";
export {
  isOneOfKey,
  readSearch,
  searchHasWords,
  searchWords,
  searchValueParts,
  type SearchProblem,
} from "./search-conditions.ts";
export {
  SEARCH_COLOR_NAMES,
  SEARCH_SCHEMA,
  SNIPPET_TEXT,
} from "./search-schema.ts";
export type { RowSearch } from "./search-matches.ts";
export type {
  CitationsRequest,
  FoundCitations,
  FoundCount,
  FoundUnits,
  FieldMarks,
  HitCondition,
  MarksRequest,
  MatchRange,
  PageExcerpt,
  NewestPapersRequest,
  PaperNamesRequest,
  UnreadPaper,
  SearchField,
  SearchHit,
  SearchCursor,
  SearchIndexCoverage,
  SearchIndexState,
  SearchKind,
  SearchPort,
  SearchRequest,
  QuerySearch,
  UnitMarks,
} from "./search.ts";
export {
  planItemFilter,
  testItemSeed,
  type ItemFilter,
  type SeedTest,
} from "./item-filter.ts";
export {
  queryItemFrom,
  queryItemSeedSchema,
  type QueryItemSeed,
} from "./item-seed.ts";
export { readQueryItemSeed } from "./read-item-seed.ts";
export { ANNOTATIONS } from "./query-annotations.ts";
export {
  ItemQueryError,
  type ItemQueryErrorCode,
  type ItemQueryErrorLocation,
} from "./error.ts";
export {
  ItemQueryDatabaseError,
  ItemQueryLayoutError,
} from "@zotlit/db/item-query";
export { QueryTimeZone } from "./query-clock.ts";
export { ItemQueryMemoryLimit } from "./value-limits.ts";
export {
  deadlineStop,
  ItemQueryStop,
  ItemQueryTimeLimit,
  type QueryStop,
} from "./query-stop.ts";
export { WORK_UNIT_NS, workLimitFor } from "./work-budget.ts";
export { ItemQueryTuning, PRODUCTION_TUNING } from "./tuning.ts";
export {
  annotationsOfItems,
  keyFilter,
  LITERAL_BYTES,
} from "./literal-limit.ts";
export { MAX_SEARCH_TEXT_LENGTH } from "./text-limit.ts";
export {
  collectQuery,
  consumeQuery,
  type QueryConsumer,
  admitCollectedQuery,
  ItemQueryResultTooLarge,
  type QuerySummary,
  withQueryStop,
} from "./query.ts";
export {
  ItemQueryFieldObserver,
  type QueryFieldUses,
} from "./query-field-uses.ts";
export { keyBeforeEach } from "./plain-diagnostic.ts";
export { FORMS } from "./match-condition.ts";
export { COUNT_FIELDS, UNLIMITED_LIMIT } from "./request.ts";
export { planPath } from "./projection.ts";
export {
  subexpressionTypes,
  type ContextRecord,
  type PlannedMember,
  type SubexpressionType,
} from "./subexpression-types.ts";
export type { StaticType } from "./filter-plan.ts";
export {
  CITING_PAPER_COUNT,
  CREATOR_LINE_SIZE,
  creatorLineOf,
  fullName,
  projectedSortKey,
  type CreatorLine,
  type LastActivitySource,
  type SortKey,
} from "./fields.ts";
export { compareScalars, compareStrings } from "./collation.ts";
export { errorValueText } from "./filter-values.ts";
export {
  errorCell,
  valueText,
  type ErrorCell,
  type ProjectionJson,
} from "./value-text.ts";
export { nameDictionary, type NameDictionary } from "./name-dictionary.ts";
export {
  FORMULA_NAME,
  FORMULA_SEGMENT,
  formulaReferences,
  type FormulaFaultPolicy,
  type FormulaReference,
} from "./formulas.ts";
export type {
  FormulaDiagnostics,
  ItemQuery,
  ItemQueryRequest,
  ProjectionValue,
  QueryResult,
  QueryGroup,
  GroupValue,
  QueryContext,
  QueryRow,
  SortSpec,
  TargetLibrary,
} from "./request.ts";
export {
  ItemQueryScheduler,
  ItemQuerySliceObserver,
  SLICE_BUDGET_MS,
  type SliceObserver,
} from "./scheduler.ts";

export {
  COMPARISON,
  comparisonMessage,
  REPORTED_FAULT,
  callSignature,
  validUsageOf,
  isMisplacedSearchColumn,
  faultMessage,
  diagnoseDecode,
  decodeCorrection,
  correctedName,
  shellArgument,
  indexAdvice,
  renderDiagnostic,
  type DecodeFault,
  type Diagnostic,
  type Comparison,
  type FaultDiagnostic,
  type DiagnosticLocation,
} from "./diagnose.ts";
export { checkQuery } from "./request.ts";
export { nearMatches } from "./near-match.ts";
export type {
  Fault,
  ItemQueryFault,
  ReportedFault,
  PlainFault,
  Span,
  Role,
  Receiver,
  Callee,
  SyntaxFault,
} from "./fault.ts";

export { ATTACHMENTS } from "./query-attachments.ts";

export { listQueryValues, type QueryValuesRequest } from "./query-values.ts";
