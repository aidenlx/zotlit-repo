import { Effect, Result, Schema } from "effect";

import type {
  ItemQueryDatabase,
  ItemQueryReaderError,
} from "@zotlit/db/item-query";
import { cannotFail } from "@zotlit/shared/cannot-fail";
import { parseIndexedKey } from "@zotlit/zotero-types/keys";

import type { CitationTerm } from "./citation-conditions.ts";
import { customFieldError } from "./custom-field-uses.ts";
import type { QueryDataset } from "./dataset.ts";
import type { Diagnostic, ExpressionWarning } from "./diagnose.ts";
import type { ItemQueryErrorCode } from "./error.ts";
import { isItemQueryError, ItemQueryError } from "./error.ts";
import type { ItemQueryFault, PlainFault } from "./fault.ts";
import type { FieldNeeds, QueryItem, SortKey } from "./fields.ts";
import type { FilterPlan } from "./filter-plan.ts";
import type {
  FORMULA_FAULT,
  FormulaFaultPolicy,
  FormulaSourceCheck,
  PlannedColumn,
  PlannedFormula,
} from "./formulas.ts";
import { formulaOrderFault, planFormulas } from "./formulas.ts";
import { mergeHits } from "./match-condition.ts";
import type { NameDictionary } from "./name-dictionary.ts";
import type { PlannedPath } from "./projection.ts";
import {
  canGroup,
  isProjectionList,
  planPath,
  readPath,
} from "./projection.ts";
import type { QueryClock } from "./query-clock.ts";
import type { QuerySources } from "./query-sources.ts";
import type {
  PlannedSearch,
  ResolvedSearch,
  SearchProblem,
  SearchText,
} from "./search-conditions.ts";
import { readSearch, resolveSearch } from "./search-conditions.ts";
import { isSearchColumn } from "./search-matches.ts";
import type { QuerySearch, SearchIndexState, SearchKind } from "./search.ts";

export interface TargetLibrary {
  readonly libraryID: number;
  readonly groupID: number | null;
}

export interface ItemQueryRequest {
  readonly uses?: Readonly<Record<string, number>>;
  readonly libraries: readonly TargetLibrary[];
  /** The Libraries whose papers `citingPaperCount` counts, so that a paper has one count whatever Libraries the query reads. Absent: the Target Libraries. */
  readonly citingLibraries?: readonly TargetLibrary[] | undefined;
  readonly filter?: string | undefined;
  /**
   * One search text: words, "quoted phrases", and words with - before them, which the search excludes, and conditions: tag:, author:, year:, type:, collection:, color:, cites: and citedby:, with - before one to exclude it.
   *
   * OR in capitals, as a word of its own, joins the two words or the two conditions of one key beside it: author:Posner memory OR attention. Parentheses with an OR inside them or beside them hold one such group: (memory OR attention). Each other parenthesis is a part of its word. An OR with no term on one side is read as nothing. An OR between a word and a condition, between conditions of two keys or next to a term with -, parentheses that hold more than one group or that are in other parentheses with an OR, and - before parentheses are request errors.
   *
   * A search unit is the item record (title, short title, creators, venue and year), an annotation (its text and its comment), a child note (its text), or an abstract. A standalone note and the note of an attachment are no search units. All words of the search match in one unit. Thus a creator name and a word of an annotation together find no row, because no unit holds the two. For that question, give the creator as a condition: author:Posner memory.
   *
   * A row is in the answer when the row or a unit below it matched and the filter holds. On Items, these units are the item record, its abstract, its child notes, and the annotations of its attachments. On Annotations, the unit is the annotation. On Attachments, the units are the annotations of the attachment. The rows are the rows of the dataset without a search: a match below an item in the trash gives no row.
   *
   * cites: finds the papers whose PDF cites the paper of its value, and citedby: the papers that its PDF cites. On Items, such a condition without - gives one row for a paper that is in the library more than once, unless copies is each.
   *
   * A condition on the paper (author, year, type, collection, cites, citedby) tests the paper of the row: the row itself on Items, and the paper of the attachment on Attachments and Annotations. With words, a color keeps or removes the annotation matches of that color (a note has no color), and a tag the matches whose unit, attachment or paper has it. With no word, the search reads no index of words and gives the rows of its conditions in the default order.
   *
   * With a word in the search and no sort, the rows are in the order of relevance: a row with a match in its item record first, then a row with a match in an annotation, then a row with a match in a child note, then a row with only a match in its abstract. A row that matches only by letters inside a longer word (plasticity in neuroplasticity) comes after all of these, in the same order of kinds. For a search of one word of at most 3 letters, a row with the whole word comes before a row with only a longer word when the whole word is in at least 10% of the annotations, notes and abstracts that match. The sort field relevance needs a word in the search.
   *
   * A search reads the window of the newest matches of each index. A request with a limit reads the next window of each index with more matches while its rows do not pass the limit, a limited number of times. With a group, these are the rows of all groups together, so when an index says cut, a group can have fewer rows than the limit. A request with no limit reads one window. The answer says cut for each index whose answer is not complete: the index has more matches, the search did not look for all the letters inside longer words, the search has more terms than the index reads, or a term has more words than the index reads.
   */
  readonly search?: string | undefined;
  /**
   * The kinds of the search units that the words of the search match: item, annotation, note or abstract. With no searchKinds, the search reads each kind of the dataset: item, annotation, note and abstract on Items, and annotation on Attachments and Annotations. A color condition reads annotation alone, so with searchKinds abstract it finds no row. matches and matchCount give only the matches of these kinds. An empty list, a kind that the dataset does not search, and searchKinds with no word in the search are request errors.
   */
  readonly searchKinds?: readonly SearchKind[] | undefined;
  /**
   * The Projection Paths and Formula paths of each row.
   *
   * With a search that has a word, two more fields are valid, here only (not in a sort, a group, a filter or a formula). matchCount is the number of matches of the row. matches holds the match in the item record, then the first 3 other matches: the matches in annotations with the best first, then the matches in child notes with the best first, then the match in the abstract. The matches by letters inside a longer word come after the others, in the same order of kinds. For a search of one word of at most 3 letters, the matches with the whole word come first when it is in at least 10% of the annotations, notes and abstracts that match. Annotations of a paper with the same type, text, comment and position give one match in matches, and matchCount counts each of them. Each match shows one field of its unit: the first field with a mark in the order title, short title, creators, venue, year (item record), comment, text (annotation), note (child note), abstract, else the first field with text. For each match: the kind of the unit (item, annotation, note or abstract), its Zotero key (the key of the item for an item record or an abstract), that field, the page label of an annotation, one snippet of the stored text of the field (for a note, its text without the markup) around its first mark (200 characters of the field at most, with … at each side that is cut), and the ranges of the matched words in the snippet, or of the typed letters alone where they are inside a longer word. A term that matched in another field of the unit has no range in the match.
   */
  readonly fields?: readonly string[] | undefined;
  readonly sort?: readonly SortSpec[] | undefined;
  readonly group?: string | undefined;
  readonly limit?: number | null | undefined;
  /** The most matches in the field matches of a row beside the one in the item record. The default is {@link OTHER_MATCHES_SHOWN}. A higher number also gives each annotation with the same type, text, comment and position as another one, after the other matches. */
  readonly otherMatchesShown?: number | undefined;
  /** The PDF pages in matches have their text and marks only in this many first rows of the answer: each page costs the unpacking of its text. A page of a later row has an empty snippet and no anchor. With no number, each row has them. */
  readonly rowsWithPageText?: number | undefined;
  /** With at-least, the engine can stop at the limit; the summary then sets matchedAtLeast. The default is exact. */
  readonly countMode?: "exact" | "at-least" | undefined;
  /** For a search with cites: or citedby: without -. On Items, one gives one row for a paper that the library has more than once: its first match in the scan, whatever the sort. each gives a row for each matching item. On each dataset, each also gives paperOf in the summary. The default is one. */
  readonly copies?: "one" | "each" | undefined;
  readonly context?: QueryContext | undefined;
  readonly formulas?: Readonly<Record<string, string>> | undefined;
  readonly onFormulaFault?: FormulaFaultPolicy | undefined;
}

export type FormulaDiagnostics = NameDictionary<
  Diagnostic<ItemQueryErrorCode> & { readonly [FORMULA_FAULT]: ItemQueryFault }
>;

export interface QueryContext {
  readonly item?: string | undefined;
  readonly attachment?: string | undefined;
}

export interface SortSpec {
  readonly field: string;
  readonly direction: "asc" | "desc";
}

export interface ItemQuery {
  readonly filter: string | null;
  readonly search?: string;
  readonly fields: readonly string[];
  readonly sort: readonly SortSpec[];
  readonly limit: number | null;
  readonly group?: string;
  readonly context?: QueryContext;
  readonly formulas?: Readonly<Record<string, string>>;
}

export type ProjectionValue =
  | null
  | string
  | number
  | boolean
  | Temporal.Instant
  | Temporal.PlainDate
  | Temporal.PlainYearMonth
  | readonly ProjectionValue[]
  | { readonly [key: string]: ProjectionValue };

export interface QueryRow {
  readonly indexedKey: string;
  readonly attachmentIndexedKey?: string;
  readonly itemIndexedKey?: string;
  /** The row has more matches than its `matchCount` (`SearchHit.cutInFile`). Only for a request that reads the matches or their count. */
  readonly matchCountAtLeast?: true;
  readonly values: Readonly<Record<string, ProjectionValue>>;
}

export type GroupValue = string | number | boolean | null;

export interface QueryGroup {
  readonly value: GroupValue;
  readonly count: number;
  readonly rows: readonly QueryRow[];
}

export type QueryResult = QueryMetadata &
  (
    | {
        readonly rows: readonly QueryRow[];
        readonly groups?: never;
        readonly totalCount?: never;
      }
    | {
        readonly groups: readonly QueryGroup[];
        readonly totalCount: number;
        readonly rows?: never;
      }
  );

export interface QueryMetadata {
  readonly warnings: readonly (
    | ExpressionWarning
    | Diagnostic<"unused-formula">
  )[];
  readonly formulaDiagnostics?: FormulaDiagnostics;
  readonly query: ItemQuery;
  /** The parts that the engine read from the search text, and the state of each index that the search read. A cut index did not give each match of the whole search. */
  readonly search?: QuerySearch;
  /** The state of the citations that `citingPaperCount` counts. Absent: the query does not read it. */
  readonly citations?: SearchIndexState;
  /** The conditions cites: and citedby: without - that name a paper, in the order of the search. The terms of one group are joined with OR. */
  readonly citationTerms?: readonly (readonly CitationTerm[])[];
  readonly returnedCount: number;
  readonly truncated: boolean;
}

export interface ItemQueryPlan<Item = never, Needs = unknown> {
  readonly dataset: QueryDataset;
  readonly query: ItemQuery;
  /** The filter of the request and the conditions of the search on the row, as one tree. */
  readonly filter: FilterPlan<Item, Needs> | null;
  /** The filter of the request alone: its warnings point into its text. */
  readonly requestFilter: FilterPlan<Item, Needs> | null;
  readonly search: PlannedSearch | null;
  readonly paths: readonly PlannedPath<Item, Needs>[];
  readonly formulas: readonly PlannedFormula<Item, Needs>[];
  readonly unusedFormulas: readonly string[];
  readonly formulaDiagnostics: FormulaDiagnostics | null;
  readonly columns: readonly PlannedColumn<Item, Needs>[];
  readonly group: PlannedGroup<Item, Needs> | null;
  readonly groupNeeds: readonly Needs[];
  readonly order: readonly SortSpec[];
  readonly sorts: readonly PlannedSort<Item, Needs>[];
}

export interface PlannedGroup<
  Item = QueryItem,
  Needs = FieldNeeds,
> extends PlannedPath<Item, Needs> {
  readonly values: (item: Item) => readonly GroupValue[];
}

const decodeGroupValueJson = Schema.decodeUnknownResult(
  Schema.fromJsonString(
    Schema.Union([Schema.String, Schema.Finite, Schema.Boolean, Schema.Null]),
  ),
);

function groupValues<Item, Needs>(
  path: PlannedPath<Item, Needs>,
): PlannedGroup<Item, Needs>["values"] {
  const wire = (value: ProjectionValue): GroupValue =>
    Result.getOrThrow(decodeGroupValueJson(JSON.stringify(value)));
  if (path.each === 0) return (item) => [wire(readPath(path, item))];
  return (item) => {
    const elements = readPath(path, item);
    const values = new Set<GroupValue>();
    if (isProjectionList(elements))
      for (const element of elements) {
        const value = wire(element);
        if (value !== null) values.add(value);
      }
    return values.size === 0 ? [null] : [...values];
  };
}

export type PlannedSort<Item = QueryItem, Needs = FieldNeeds> =
  | {
      readonly kind: "field";
      readonly direction: SortSpec["direction"];
      readonly needs: Needs;
      readonly key: (item: Item, clock: QueryClock) => SortKey;
    }
  | { readonly kind: "relevance"; readonly direction: SortSpec["direction"] };

export const COUNT_FIELDS: readonly string[] = [];
export const UNLIMITED_LIMIT = "all";
const RELEVANCE = "relevance";
const RELEVANCE_ORDER: readonly SortSpec[] = [
  { field: RELEVANCE, direction: "asc" },
];

function searchFault(text: string, found: SearchProblem): PlainFault {
  const base = {
    kind: "plain",
    code: "invalid-search",
    reason: ["search", text, found],
  } as const;
  switch (found.problem) {
    case "no-word":
      return { ...base, indexAdvice: "search" };
    case "year":
      return base;
    case "form":
      return {
        ...base,
        indexAdvice: "or",
        form: found.part.kind,
        at: { from: found.part.from, to: found.part.to },
      };
  }
}

const searchedKinds = (
  { searchKinds, optInSearchKinds }: QueryDataset,
  asked: readonly SearchKind[] | undefined,
): readonly SearchKind[] =>
  asked === undefined
    ? searchKinds
    : [...searchKinds, ...optInSearchKinds].filter((kind) =>
        asked.includes(kind),
      );

function searchKindsFault(
  dataset: QueryDataset,
  kinds: readonly SearchKind[],
  read: SearchText | null,
): { readonly fault: PlainFault; readonly index?: number } | null {
  const index =
    read === null || read.terms.length === 0
      ? null
      : kinds.findIndex(
          (kind) =>
            !dataset.searchKinds.includes(kind) &&
            !dataset.optInSearchKinds.includes(kind),
        );
  if (index === -1 && kinds.length > 0) return null;
  return {
    ...(index !== null && index >= 0 && { index }),
    fault: {
      kind: "plain",
      code: "invalid-search",
      indexAdvice: "search",
      reason: [
        "search-kinds",
        {
          family: dataset.family,
          searchKinds: [...dataset.searchKinds, ...dataset.optInSearchKinds],
        },
        !!read,
        index,
        index === null ? null : (kinds[index] ?? null),
      ],
    },
  };
}

function joinFilters<Item, Needs>(
  request: FilterPlan<Item, Needs> | null,
  conditions: FilterPlan<Item, Needs> | null,
): FilterPlan<Item, Needs> | null {
  if (!request || !conditions) return request ?? conditions;
  return {
    root: {
      kind: "binary",
      operator: "&&",
      left: request.root,
      right: conditions.root,
      valueType: "boolean",
      from: request.root.from,
      to: request.root.to,
    },
    warnings: request.warnings,
    needs: [...new Set([...request.needs, ...conditions.needs])],
    customFields: request.customFields,
  };
}

function withHit(
  search: ResolvedSearch,
  plans: readonly (FilterPlan<never, unknown> | null)[],
  kinds: readonly SearchKind[],
): PlannedSearch {
  const hit = mergeHits(
    plans.flatMap((plan) => (plan?.matchHit ? [plan.matchHit] : [])),
  );
  return {
    ...search,
    hit,
    kinds:
      hit?.colors == null
        ? kinds
        : kinds.filter((kind) => kind === "annotation"),
  };
}

function parseRequest(
  dataset: QueryDataset,
  request: Omit<ItemQueryRequest, "libraries">,
  { sourceCheck }: { sourceCheck?: FormulaSourceCheck | undefined } = {},
) {
  let context: QueryContext | undefined;
  for (const member of ["item", "attachment"] as const) {
    const key = request.context?.[member];
    if (key === undefined) continue;
    const parsed = parseIndexedKey(key);
    if (!parsed || (parsed.groupID !== null && parsed.groupID <= 0)) {
      return ItemQueryError.make({
        dataset,
        location: { argument: "context", path: `context.${member}` },
        fault: {
          kind: "plain",
          code: "invalid-context",
          reason: ["context-key", member, key],
        },
      });
    }
    context = { ...context, [member]: key };
  }

  let read: SearchText | null = null;
  if (request.search !== undefined) {
    const found = readSearch(request.search);
    if ("problem" in found) {
      const fault = searchFault(request.search, found);
      return ItemQueryError.make({
        dataset,
        location: {
          argument: "search",
          ...(fault.at && { span: fault.at }),
        },
        argumentText: request.search,
        fault,
      });
    }
    read = found;
  }
  const words = read !== null && read.terms.length > 0;
  if (request.searchKinds !== undefined) {
    const found = searchKindsFault(dataset, request.searchKinds, read);
    if (found)
      return ItemQueryError.make({
        dataset,
        location: {
          argument: "search-in",
          ...(found.index !== undefined && {
            index: found.index,
            path: `search-in[${found.index}]`,
          }),
        },
        argumentText: JSON.stringify(request.searchKinds),
        fault: found.fault,
      });
  }

  const fields = request.fields ?? dataset.defaultFields;
  const formulas = planFormulas(dataset, {
    formulas: request.formulas,
    filter: request.filter,
    fields,
    context,
    policy: request.onFormulaFault ?? "fail",
    sourceCheck,
  });
  if (isItemQueryError(formulas)) return formulas;

  let filter: FilterPlan<never, unknown> | null = null;
  if (request.filter !== undefined) {
    const planned = dataset.planFilter(request.filter, context, {
      formula: formulas.resolve,
      match: words ? "lift" : "no-search",
    });
    if ("kind" in planned) {
      if (planned.kind === "reads-faulted-formula")
        return formulas.filterFailure(planned);
      return ItemQueryError.make({
        dataset,
        context,
        fault: planned,
        location: {
          argument: "filter",
          span:
            planned.kind === "syntax"
              ? { from: planned.fault.from, to: planned.fault.to }
              : planned.at,
        },
        argumentText: request.filter,
      });
    }
    filter = planned;
  }

  const paths: PlannedPath<never, unknown>[] = [];
  const columns: PlannedColumn[] = [];
  for (const [index, text] of fields.entries()) {
    const formula = formulas.column(index);
    if (isItemQueryError(formula)) return formula;
    if (formula === "left-out") continue;
    if (formula !== null) {
      columns.push(formula);
      continue;
    }
    if (isSearchColumn(text)) {
      if (!words) {
        return ItemQueryError.make({
          dataset,
          location: { argument: "fields", index, path: `fields[${index}]` },
          argumentText: JSON.stringify(fields),
          fault: {
            kind: "plain",
            code: "matches-without-search",
            indexAdvice: "fields",
            reason: ["search-field", text, !!read],
          },
        });
      }
      columns.push({ kind: "search", field: text });
      continue;
    }
    const path = planPath(text, dataset.resolvePath);
    if ("kind" in path) {
      return ItemQueryError.make({
        dataset,
        fault: path,
        location: { argument: "fields", index, path: `fields[${index}]` },
        argumentText: JSON.stringify(fields),
      });
    }
    paths.push(path);
    columns.push({ kind: "path", path });
  }

  let group: PlannedGroup<never, unknown> | null = null;
  if (request.group !== undefined) {
    const text = request.group;
    const fail = (fault: ItemQueryFault) =>
      ItemQueryError.make({
        dataset,
        fault,
        location: { argument: "group" },
        argumentText: text,
      });
    const byFormula = formulaOrderFault("invalid-group", text);
    if (byFormula) return fail(byFormula);
    const path = planPath(text, dataset.resolvePath);
    if ("kind" in path) return fail(path);
    if (!canGroup(path.shape, path.each))
      return fail({
        kind: "group",
        problem:
          path.each > 1
            ? "each"
            : path.each === 0 && path.shape.kind === "list"
              ? "list"
              : "scalar",
        name: text,
        at: { from: 0, to: text.length },
      });
    group = { ...path, values: groupValues(path) };
  }

  const sort = request.sort ?? (words ? RELEVANCE_ORDER : dataset.defaultSort);
  const sorts: PlannedSort<never, unknown>[] = [];
  for (const [index, { field, direction }] of sort.entries()) {
    const byFormula = formulaOrderFault("unsortable-field", field);
    if (byFormula) {
      return ItemQueryError.make({
        dataset,
        location: { argument: "sort", index, path: `sort[${index}].field` },
        argumentText: JSON.stringify(sort),
        fault: byFormula,
      });
    }
    if (field === RELEVANCE) {
      if (!words) {
        return ItemQueryError.make({
          dataset,
          location: { argument: "sort", index, path: `sort[${index}].field` },
          argumentText: JSON.stringify(sort),
          fault: {
            kind: "plain",
            code: "relevance-without-search",
            indexAdvice: "sort",
            reason: ["relevance", !!read],
          },
        });
      }
      sorts.push({ kind: "relevance", direction });
      continue;
    }
    const sortable = dataset.sortable(field);
    if (!sortable) {
      return ItemQueryError.make({
        dataset,
        location: { argument: "sort", index, path: `sort[${index}].field` },
        argumentText: JSON.stringify(sort),
        fault: {
          kind: "unknown",
          role: "sortable-field",
          name: field,
          at: { from: 0, to: field.length },
        },
      });
    }
    sorts.push({ kind: "field", direction, ...sortable });
  }
  const tieBreakers = dataset.tieBreakers.filter(
    (tie) => !sort.some(({ field }) => field === tie.field),
  );
  for (const { field, direction } of tieBreakers) {
    sorts.push({ kind: "field", direction, ...dataset.sortable(field)! });
  }

  const limit = request.limit ?? null;
  if (limit !== null && !(Number.isSafeInteger(limit) && limit > 0)) {
    return ItemQueryError.make({
      dataset,
      location: { argument: "limit" },
      fault: {
        kind: "plain",
        code: "invalid-limit",
        reason: ["limit", limit],
      },
    });
  }

  const planned = formulas.finish();
  const normalized = sort.map(({ field, direction }) => ({
    field,
    direction,
  }));
  return {
    dataset,
    query: {
      filter: request.filter ?? null,
      ...(read && { search: read.text }),
      fields: [...fields],
      sort: normalized,
      limit,
      ...(request.group === undefined ? {} : { group: request.group }),
      ...(context === undefined ? {} : { context }),
      ...(request.formulas === undefined
        ? {}
        : { formulas: { ...request.formulas } }),
    },
    read,
    context,
    filter,
    paths,
    formulas: planned.planned,
    unusedFormulas: planned.unused,
    formulaDiagnostics: planned.diagnostics,
    columns,
    group,
    groupNeeds: group ? [group.needs] : [],
    order: [...normalized, ...tieBreakers],
    sorts,
  };
}

export function checkQuery(
  dataset: QueryDataset,
  query: Omit<ItemQueryRequest, "libraries"> & {
    customFields?: readonly string[] | undefined;
  },
) {
  const parsed = parseRequest(dataset, query);
  if (isItemQueryError(parsed)) return parsed;
  if (parsed.read && parsed.read.hints.length > 0)
    return ItemQueryError.make({
      dataset,
      location: { argument: "search" },
      fault: {
        kind: "plain",
        code: "invalid-search",
        indexAdvice: "search",
        reason: ["conditions"],
      },
    });
  return customFieldError(parsed, query.customFields ?? []);
}

export function planRequest(
  dataset: QueryDataset,
  request: ItemQueryRequest,
  sources: Pick<QuerySources, "formulaSourceCheck" | "searchVocabulary">,
): Effect.Effect<
  ItemQueryPlan,
  ItemQueryError | ItemQueryReaderError,
  ItemQueryDatabase
> {
  return Effect.gen(function* () {
    const sourceCheck = yield* sources.formulaSourceCheck(request);
    const libraryIDs = request.libraries.map((library) => library.libraryID);
    const repeated = libraryIDs.findIndex(
      (libraryID, index) => libraryIDs.indexOf(libraryID) !== index,
    );
    if (repeated !== -1) {
      return yield* ItemQueryError.make({
        dataset,
        location: { argument: "libraries", index: repeated },
        fault: {
          kind: "plain",
          code: "duplicate-library",
          reason: ["duplicate-library", libraryIDs[repeated]!],
        },
      });
    }

    const parsed = parseRequest(dataset, request, {
      sourceCheck,
    });
    if (isItemQueryError(parsed)) return yield* parsed;
    const { read, context, filter, ...plan } = parsed;
    const search =
      read &&
      (yield* resolveSearch(
        dataset.id,
        read,
        sources.searchVocabulary(request.libraries),
      ));
    let conditions: FilterPlan<never, unknown> | null = null;
    if (search?.filter != null) {
      const planned = dataset.planFilter(search.filter, context, {
        match: "lift",
      });
      if ("kind" in planned)
        return yield* cannotFail(
          `The conditions of the search ${JSON.stringify(search.text)} give a filter that does not plan: ${search.filter}`,
          planned,
        );
      conditions = planned;
    }

    return {
      ...plan,
      filter: joinFilters(filter, conditions),
      requestFilter: filter,
      search:
        search &&
        withHit(
          search,
          [filter, conditions],
          searchedKinds(dataset, request.searchKinds),
        ),
    };
  });
}
