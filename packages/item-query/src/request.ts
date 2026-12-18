import { Effect, Result, Schema } from "effect";

import { regex } from "@zotlit/config/regex";
import type {
  ItemQueryDatabase,
  ItemQueryReaderError,
} from "@zotlit/db/item-query";
import { cannotFail } from "@zotlit/shared/cannot-fail";
import type { UnsupportedSearchForm } from "@zotlit/shared/search-string";
import { parseIndexedKey } from "@zotlit/zotero-types/keys";

import { customFieldError } from "./custom-field-uses.ts";
import type { QueryDataset } from "./dataset.ts";
import type { Diagnostic } from "./diagnose.ts";
import type { ItemQueryErrorCode } from "./error.ts";
import { isItemQueryError, ItemQueryError } from "./error.ts";
import type { ItemQueryFault, PlainFault } from "./fault.ts";
import type { FieldNeeds, QueryItem, SortKey } from "./fields.ts";
import type { FilterPlan } from "./filter-plan.ts";
import type {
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
import { isSearchColumn, SEARCH_COLUMN_PREDICATES } from "./search-matches.ts";
import type { QuerySearch, SearchKind } from "./search.ts";

export interface TargetLibrary {
  readonly libraryID: number;
  readonly groupID: number | null;
}

export interface ItemQueryRequest {
  readonly uses?: Readonly<Record<string, number>>;
  readonly libraries: readonly TargetLibrary[];
  readonly filter?: string | undefined;
  /**
   * One search text: words, "quoted phrases", and words with - before them, which the search excludes, and conditions: tag:, author:, year:, type:, collection: and color:, with - before one to exclude it (ADR 0138).
   *
   * OR in capitals, as a word of its own, joins the two words or the two conditions of one key beside it: author:Posner memory OR attention. Parentheses with an OR inside them or beside them hold one such group: (memory OR attention). Each other parenthesis is a part of its word. An OR with no term on one side is read as nothing. An OR between a word and a condition, between conditions of two keys or next to a term with -, parentheses that hold more than one group or that are in other parentheses with an OR, and - before parentheses are request errors.
   *
   * A search unit is the item record (title, short title, creators, venue and year), an annotation (its text and its comment), a child note (its text), or an abstract. A standalone note and the note of an attachment are no search units. All words of the search match in one unit. Thus a creator name and a word of an annotation together find no row, because no unit holds the two. For that question, give the creator as a condition: author:Posner memory.
   *
   * A row is in the answer when the row or a unit below it matched and the filter holds. On Items, these units are the item record, its abstract, its child notes, and the annotations of its attachments. On Annotations, the unit is the annotation. On Attachments, the units are the annotations of the attachment. The rows are the rows of the dataset without a search: a match below an item in the trash gives no row.
   *
   * A condition on the paper (author, year, type, collection) tests the paper of the row: the row itself on Items, and the paper of the attachment on Attachments and Annotations. With words, a color keeps or removes the annotation matches of that color (a note has no color), and a tag the matches whose unit, attachment or paper has it. With no word, the search reads no index and gives the rows of its conditions in the default order.
   *
   * With a word in the search and no sort, the rows are in the order of relevance: a row with a match in its item record first, then a row with a match in an annotation, then a row with a match in a child note, then a row with only a match in its abstract. The sort field relevance needs a word in the search.
   *
   * A search reads the window of the newest matches of each index. A request with a limit reads the next window of each index with more matches while its rows do not pass the limit, a limited number of times. With a group, these are the rows of all groups together, so when an index says cut, a group can have fewer rows than the limit. A request with no limit reads one window. The answer says cut for each index whose answer is not complete: the index has more matches, the search has more terms than the index reads, or a term has more words than the index reads.
   */
  readonly search?: string | undefined;
  /**
   * The kinds of the search units that the words of the search match: item, annotation, note or abstract. With no searchKinds, the search reads each kind of the dataset: item, annotation, note and abstract on Items, and annotation on Attachments and Annotations. A color condition reads annotation alone, so with searchKinds abstract it finds no row. matches and matchCount give only the matches of these kinds. An empty list, a kind that the dataset does not search, and searchKinds with no word in the search are request errors.
   */
  readonly searchKinds?: readonly SearchKind[] | undefined;
  /**
   * The Projection Paths and Formula paths of each row.
   *
   * With a search that has a word, two more fields are valid, here only (not in a sort, a group, a filter or a formula). matchCount is the number of matches of the row. matches holds its first 3 matches: the match in the item record, then the matches in annotations with the best first, then the matches in child notes with the best first, then the match in the abstract. Each match shows one field of its unit: the first field with a mark in the order title, short title, creators, venue, year (item record), comment, text (annotation), note (child note), abstract, else the first field with text. For each match: the kind of the unit (item, annotation, note or abstract), its Zotero key (the key of the item for an item record or an abstract), that field, the page label of an annotation, one snippet of the stored text of the field (for a note, its text without the markup) around its first mark (200 characters of the field at most, with … at each side that is cut), and the ranges of the matched words in the snippet. A term that matched in another field of the unit has no range in the match.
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
  /** The parts that the engine read from the search text, and the state of each index that the search read. A cut index did not give each match of the whole search. */
  readonly search?: QuerySearch;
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

export const SEARCH_FORMS: Readonly<
  Record<
    UnsupportedSearchForm,
    { readonly says: string; readonly action: string }
  >
> = {
  "word-or-condition": {
    says: "joins a word and a condition with OR",
    action:
      "Join only words, such as memory OR attention, or only conditions of one key, such as tag:a OR tag:b. For a word or a condition, do one search for the word and one search for the condition.",
  },
  "two-keys": {
    says: "joins conditions of two keys with OR",
    action:
      "Join conditions of one key, such as tag:a OR tag:b. Write an or of two keys in the filter.",
  },
  "excluded-in-or": {
    says: "has a - in an OR",
    action:
      "Remove the -, or exclude the term apart from the OR, such as memory OR attention -survey.",
  },
  "more-in-parentheses": {
    says: "has parentheses with an OR, and the parentheses hold more than the terms of that OR",
    action:
      "Put in parentheses only the words or the conditions that OR joins, such as (memory OR attention) author:Posner.",
  },
  "nested-parentheses": {
    says: "has parentheses with an OR in other parentheses with an OR",
    action: "Write one level of parentheses, such as (a OR b OR c).",
  },
  "excluded-parentheses": {
    says: "has a - before a parenthesis",
    action:
      "Put a - before each word to exclude, such as -memory -attention. The search then removes each match that has one of these words.",
  },
};

const KEY_BEFORE_PARENTHESES = regex(
  '^(?<key>(?<minus>[-－]?)[^\\s:：()（）]+[:：])[(（](?<inside>[^-－\\s()（）"][^\\s()（）"]*(?:\\s+OR\\s+[^-－\\s()（）"][^\\s()（）"]*)+)[)）]',
  "u",
);
const OR_BETWEEN = /\s+OR\s+/u;

function keyBeforeEach(rest: string): string | undefined {
  const { key, minus, inside } =
    KEY_BEFORE_PARENTHESES.exec(rest)?.groups ?? {};
  if (key === undefined || inside === undefined) return undefined;
  const join = minus === "" ? " OR " : " ";
  const form = inside.split(OR_BETWEEN).map((value) => key + value);
  return `Write ${form.join(join)}, with the key before each value.`;
}

function searchFault(text: string, found: SearchProblem): PlainFault {
  const quoted = JSON.stringify(text);
  switch (found.problem) {
    case "no-word": {
      const fault = (message: string, action: string): PlainFault => ({
        kind: "plain",
        code: "invalid-search",
        indexAdvice: "search",
        message,
        action,
      });
      const findOne =
        "Give a word, such as climate, or a condition, such as author:Posner, or omit the search.";
      if (text.trim() === "") return fault("The search is empty.", findOne);
      if (found.excluded && found.conditions)
        return fault(
          `The search ${quoted} has a - before each word. A word to exclude needs a word to find, and the conditions alone do not count.`,
          'Give a word to find, such as climate -model, or exclude the word in a filter, such as !title.icontains("model").',
        );
      return found.excluded
        ? fault(
            `The search ${quoted} has a - before each word, so it only excludes words.`,
            "Give at least one word without - before it, such as climate -model, or omit the search.",
          )
        : fault(
            `The search ${quoted} has no word with a letter or a number, and no condition.`,
            findOne,
          );
    }
    case "year":
      return {
        kind: "plain",
        code: "invalid-search",
        message: `year:${found.value} is not a year or a span of years.`,
        action: "Write the year as 2019, 2015..2019, 2015.. or ..1990.",
      };
    case "form": {
      const { kind, text: part, from, to } = found.part;
      const { says, action } = SEARCH_FORMS[kind];
      return {
        kind: "plain",
        code: "invalid-search",
        indexAdvice: "or",
        at: { from, to },
        form: kind,
        message: `The part ${JSON.stringify(part)} of the search ${says}.`,
        action:
          (kind === "word-or-condition"
            ? keyBeforeEach(text.slice(from))
            : undefined) ?? action,
      };
    }
  }
}

function searchKindsFault(
  dataset: QueryDataset,
  kinds: readonly SearchKind[],
  read: SearchText | null,
): { readonly fault: PlainFault; readonly index?: number } | null {
  const fault = (message: string, action: string): PlainFault => ({
    kind: "plain",
    code: "invalid-search",
    indexAdvice: "search",
    message,
    action,
  });
  const known = dataset.searchKinds;
  const listed = (joint: "and" | "or") =>
    known.length === 1
      ? known[0]!
      : `${known.slice(0, -1).join(", ")} ${joint} ${known.at(-1)}`;
  if (read === null || read.terms.length === 0)
    return {
      fault: fault(
        `searchKinds names the kinds of units that the words of a search match, and ${read ? "the search has only conditions" : "the request has no search"}.`,
        read
          ? "Give a word in the search, or omit searchKinds."
          : "Give a search with a word, or omit searchKinds.",
      ),
    };
  if (kinds.length === 0)
    return {
      fault: fault(
        "searchKinds is empty, so the search reads no unit.",
        `Name ${listed("or")} in searchKinds, or omit searchKinds to read each kind.`,
      ),
    };
  const index = kinds.findIndex((kind) => !known.includes(kind));
  return index === -1
    ? null
    : {
        index,
        fault: fault(
          `${dataset.family} searches ${listed("and")} units, and searchKinds[${index}] is ${JSON.stringify(kinds[index])}.`,
          `Name only ${listed("or")} in searchKinds, or omit searchKinds.`,
        ),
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
  {
    indexed,
    sourceCheck,
  }: { indexed: boolean; sourceCheck?: FormulaSourceCheck | undefined },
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
          message: `this.${member} names ${JSON.stringify(key)}, which is not an Indexed Key.`,
          action:
            'Bind an Indexed Key: a Zotero Key such as "ABCD2345", with g<groupID> after it for a group Library.',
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
  const words = indexed && read !== null && read.terms.length > 0;
  if (request.searchKinds !== undefined) {
    const found = searchKindsFault(dataset, request.searchKinds, read);
    if (found)
      return ItemQueryError.make({
        dataset,
        location: {
          argument: "searchKinds",
          ...(found.index !== undefined && {
            index: found.index,
            path: `searchKinds[${found.index}]`,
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
            message: read
              ? `${text} ${SEARCH_COLUMN_PREDICATES[text]}, and the search has only conditions.`
              : `${text} ${SEARCH_COLUMN_PREDICATES[text]}, and the request has no search.`,
            action: read
              ? `Give a word in the search, or remove ${text} from the fields.`
              : `Give a search, or remove ${text} from the fields.`,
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
            message: read
              ? "relevance puts the rows in the order of how well they match the words of the search, and the search has only conditions."
              : "relevance puts the rows in the order of how well they match the search, and the request has no search.",
            action: read
              ? "Give a word in the search, or sort by another field, such as dateModified."
              : "Give a search, or sort by another field, such as dateModified.",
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
        message: `The limit ${limit} is not a positive integer.`,
        action: "Use a positive integer, or omit the limit to get every match.",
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
  indexed: boolean,
) {
  const parsed = parseRequest(dataset, query, { indexed });
  if (isItemQueryError(parsed)) return parsed;
  if (
    parsed.read &&
    ((!indexed && parsed.read.terms.length > 0) || parsed.read.hints.length > 0)
  )
    return ItemQueryError.make({
      dataset,
      location: { argument: "search" },
      fault: {
        kind: "plain",
        code: "invalid-search",
        indexAdvice: "search",
        message: "The search has invalid terms or operators.",
        action: "Use conditions or a filter.",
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
          message: `The request names the Library with the local ID ${libraryIDs[repeated]} twice.`,
          action: "Name each Target Library once.",
        },
      });
    }

    const parsed = parseRequest(dataset, request, {
      indexed: true,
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
          dataset.searchKinds.filter(
            (kind) => request.searchKinds?.includes(kind) ?? true,
          ),
        ),
    };
  });
}
