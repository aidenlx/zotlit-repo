import { Effect, Result, Schema } from "effect";

import { parseSearch } from "@zotlit/shared/search-string";
import type { SearchTerm } from "@zotlit/shared/search-string";
import { parseIndexedKey } from "@zotlit/zotero-types/keys";

import type { QueryDataset } from "./dataset.ts";
import type { Diagnostic } from "./diagnose.ts";
import type { ItemQueryErrorCode } from "./error.ts";
import { isItemQueryError, ItemQueryError } from "./error.ts";
import type { ItemQueryFault } from "./fault.ts";
import type { FieldNeeds, QueryItem, SortKey } from "./fields.ts";
import type { FilterPlan } from "./filter-plan.ts";
import type {
  FormulaFaultPolicy,
  FormulaSourceCheck,
  PlannedColumn,
  PlannedFormula,
} from "./formulas.ts";
import { formulaOrderFault, planFormulas } from "./formulas.ts";
import type { NameDictionary } from "./name-dictionary.ts";
import type { PlannedPath } from "./projection.ts";
import {
  canGroup,
  isProjectionList,
  planPath,
  readPath,
} from "./projection.ts";
import type { QueryClock } from "./query-clock.ts";
import { isSearchColumn, SEARCH_COLUMN_PREDICATES } from "./search-matches.ts";
import type { QuerySearch } from "./search.ts";

export interface TargetLibrary {
  readonly libraryID: number;
  readonly groupID: number | null;
}

export interface ItemQueryRequest {
  readonly uses?: Readonly<Record<string, number>>;
  readonly libraries: readonly TargetLibrary[];
  readonly filter?: string | undefined;
  /**
   * One search text: words, "quoted phrases", and words with - before them, which the search excludes.
   *
   * A search unit is the item record (title, short title, creators, venue and year), an annotation (its text and its comment), or an abstract. All words of the search match in one unit. Thus a creator name and a word of an annotation together find no row, because no unit holds the two. For that question, search for the word of the annotation and give the creator in the filter.
   *
   * A row is in the answer when the row or a unit below it matched and the filter holds. On Items, these units are the item record, its abstract, and the annotations of its attachments. On Annotations, the unit is the annotation. On Attachments, the units are the annotations of the attachment. The rows are the rows of the dataset without a search: a match below an item in the trash gives no row.
   *
   * With a search and no sort, the rows are in the order of relevance. The sort field relevance needs a search.
   *
   * A search reads the window of the newest matches of each index. A request with a limit reads the next window of each index with more matches while its rows do not pass the limit, a limited number of times. With a group, these are the rows of all groups together, so when an index says cut, a group can have fewer rows than the limit. A request with no limit reads one window. The answer says cut for each index whose answer is not complete: the index has more matches, or the search has more terms than the index reads.
   */
  readonly search?: string | undefined;
  /**
   * The Projection Paths and Formula paths of each row.
   *
   * With a search, two more fields are valid, here only (not in a sort, a group, a filter or a formula). matchCount is the number of matches of the row. matches holds its best 3 matches, best first. Each match shows one field of its unit: the first field with a mark in the order title, short title, creators, venue, year (item record), comment, text (annotation), abstract, else the first field with text. For each match: the kind of the unit (item, annotation or abstract), its Zotero key, that field, the page label of an annotation, one snippet of the stored text of the field around its first mark (200 characters at most, with … where it is cut), and the ranges of the matched words in the snippet. A term that matched in another field of the unit has no range in the match.
   */
  readonly fields?: readonly string[] | undefined;
  readonly sort?: readonly SortSpec[] | undefined;
  readonly group?: string | undefined;
  readonly limit?: number | null | undefined;
  readonly context?: QueryContext | undefined;
  readonly formulas?: Readonly<Record<string, string>> | undefined;
  readonly onFormulaFault?: FormulaFaultPolicy | undefined;
}

export type FormulaDiagnostics = NameDictionary<Diagnostic<ItemQueryErrorCode>>;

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
  readonly warnings: readonly Diagnostic<
    | "never-true"
    | "always-true"
    | "key-outside-target-libraries"
    | "unknown-collection"
    | "unused-formula"
  >[];
  readonly formulaDiagnostics?: FormulaDiagnostics;
  readonly query: ItemQuery;
  /** The terms that the engine read from the search text, and the state of each index that the search read. A cut index has more matches than it gave. */
  readonly search?: QuerySearch;
  readonly returnedCount: number;
  readonly truncated: boolean;
}

export interface ItemQueryPlan<Item = never, Needs = unknown> {
  readonly dataset: QueryDataset;
  readonly query: ItemQuery;
  readonly filter: FilterPlan<Item, Needs> | null;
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

export interface PlannedSearch {
  readonly text: string;
  readonly terms: readonly SearchTerm[];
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

export function planRequest(
  dataset: QueryDataset,
  request: ItemQueryRequest,
  sourceCheck?: FormulaSourceCheck,
): Effect.Effect<ItemQueryPlan, ItemQueryError> {
  return Effect.gen(function* () {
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
          message: `The request names the Library with the local ID ${libraryIDs[repeated]} twice.`,
          action: "Name each Target Library once.",
        },
      });
    }

    let context: QueryContext | undefined;
    for (const member of ["item", "attachment"] as const) {
      const key = request.context?.[member];
      if (key === undefined) continue;
      const parsed = parseIndexedKey(key);
      if (!parsed || (parsed.groupID !== null && parsed.groupID <= 0)) {
        return yield* ItemQueryError.make({
          dataset,
          location: { argument: "context", path: `context.${member}` },
          fault: {
            kind: "plain",
            code: "invalid-context",
            message: `this.${member} names ${JSON.stringify(key)}, which is not an Indexed Key.`,
            action:
              'Bind an Indexed Key: a Zotero Key such as "ABCD2345", with g<groupID> after it for a group Library.',
          },
        });
      }
      context = { ...context, [member]: key };
    }

    let search: PlannedSearch | null = null;
    if (request.search !== undefined) {
      const text = request.search;
      const { terms } = parseSearch(text, []);
      if (!terms.some((term) => !term.excluded)) {
        return yield* ItemQueryError.make({
          dataset,
          location: { argument: "search" },
          argumentText: text,
          fault: {
            kind: "plain",
            code: "invalid-search",
            message:
              terms.length === 0
                ? `The search ${JSON.stringify(text)} has no word to find.`
                : `The search ${JSON.stringify(text)} has a - before each word, so it only excludes words.`,
            action:
              "Give at least one word without - before it, such as climate -model, or omit the search.",
          },
        });
      }
      search = { text, terms };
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
    if (isItemQueryError(formulas)) return yield* formulas;

    let filter: FilterPlan<never, unknown> | null = null;
    if (request.filter !== undefined) {
      const planned = dataset.planFilter(
        request.filter,
        context,
        formulas.resolve,
      );
      if ("kind" in planned) {
        if (planned.kind === "reads-faulted-formula")
          return yield* formulas.filterFailure(planned);
        return yield* ItemQueryError.make({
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
      if (isItemQueryError(formula)) return yield* formula;
      if (formula === "left-out") continue;
      if (formula !== null) {
        columns.push(formula);
        continue;
      }
      if (isSearchColumn(text)) {
        if (!search) {
          return yield* ItemQueryError.make({
            dataset,
            location: { argument: "fields", index, path: `fields[${index}]` },
            argumentText: JSON.stringify(fields),
            fault: {
              kind: "plain",
              code: "matches-without-search",
              message: `${text} ${SEARCH_COLUMN_PREDICATES[text]}, and the request has no search.`,
              action: `Give a search, or remove ${text} from the fields.`,
            },
          });
        }
        columns.push({ kind: "search", field: text });
        continue;
      }
      const path = planPath(text, dataset.resolvePath);
      if ("kind" in path) {
        return yield* ItemQueryError.make({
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
      if (byFormula) return yield* fail(byFormula);
      const path = planPath(text, dataset.resolvePath);
      if ("kind" in path) return yield* fail(path);
      if (!canGroup(path.shape, path.each))
        return yield* fail({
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

    const sort =
      request.sort ?? (search ? RELEVANCE_ORDER : dataset.defaultSort);
    const sorts: PlannedSort<never, unknown>[] = [];
    for (const [index, { field, direction }] of sort.entries()) {
      const byFormula = formulaOrderFault("unsortable-field", field);
      if (byFormula) {
        return yield* ItemQueryError.make({
          dataset,
          location: { argument: "sort", index, path: `sort[${index}].field` },
          argumentText: JSON.stringify(sort),
          fault: byFormula,
        });
      }
      if (field === RELEVANCE) {
        if (!search) {
          return yield* ItemQueryError.make({
            dataset,
            location: { argument: "sort", index, path: `sort[${index}].field` },
            argumentText: JSON.stringify(sort),
            fault: {
              kind: "plain",
              code: "relevance-without-search",
              message:
                "relevance puts the rows in the order of how well they match the search, and the request has no search.",
              action:
                "Give a search, or sort by another field, such as dateModified.",
            },
          });
        }
        sorts.push({ kind: "relevance", direction });
        continue;
      }
      const sortable = dataset.sortable(field);
      if (!sortable) {
        return yield* ItemQueryError.make({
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
      return yield* ItemQueryError.make({
        dataset,
        location: { argument: "limit" },
        fault: {
          kind: "plain",
          code: "invalid-limit",
          message: `The limit ${limit} is not a positive integer.`,
          action:
            "Use a positive integer, or omit the limit to get every match.",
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
        ...(search && { search: search.text }),
        fields: [...fields],
        sort: normalized,
        limit,
        ...(request.group === undefined ? {} : { group: request.group }),
        ...(context === undefined ? {} : { context }),
        ...(request.formulas === undefined
          ? {}
          : { formulas: { ...request.formulas } }),
      },
      filter,
      search,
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
  });
}
