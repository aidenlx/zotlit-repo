import type { ItemQueryLayoutError } from "@zotlit/db/item-query";
import type {
  Diagnostic as EngineDiagnostic,
  ItemQueryError,
  FormulaDiagnostics,
  QuerySearch,
  QuerySummary,
  SearchIndexCoverage,
} from "@zotlit/item-query";
import {
  COMPARISON,
  FORMULA_FAULT,
  nameDictionary,
  comparisonMessage,
  shellArgument,
  regexpRule,
  operandMessage,
  SEARCH_FORMS,
} from "@zotlit/item-query";
import type { UnsupportedSearchForm } from "@zotlit/shared/search-string";
import type { LibrarySelector } from "@zotlit/zotero-reads/contract/library-scope.ts";
import { selectorKey } from "@zotlit/zotero-reads/contract/library-scope.ts";

import type { Correction } from "./advice.ts";
import type { SearchCut } from "./search-cut.ts";

type Facts<C extends string> = Omit<
  EngineDiagnostic<C>,
  "message" | "report" | "hint" | typeof COMPARISON
>;
export interface Reply<Code extends string = string> extends Facts<Code> {
  readonly message: Diagnostic;
  readonly hint: Diagnostic;
  readonly report: readonly [Diagnostic, ...Diagnostic[], Diagnostic];
  readonly corrections?: readonly Correction[];
  readonly replica?: {
    readonly state: keyof typeof NO_COPY_REASON;
    readonly reason?: never;
  };
}

interface Quoted {
  readonly value: string;
}
export function quote(value: string): Quoted {
  return { value };
}
function literal({ value }: Quoted) {
  return JSON.stringify(value);
}
function label(data: Quoted) {
  return /^[a-zA-Z_][\w.-]*(?:\[\d+\][\w.-]*)*$/u.test(data.value)
    ? data.value
    : literal(data);
}

export const TIME_LIMIT_HINTS = {
  hint: "Narrow the query with a more specific condition, one Library or fewer rows.",
};
export const INLINE_MAX_BYTES = 1024 * 1024;
export interface FailureFacts {
  readonly parameter?:
    | "fields"
    | "sort"
    | "limit"
    | "library"
    | "id"
    | undefined;
  readonly library?: LibrarySelector;
  readonly missing?: ItemQueryLayoutError["missing"];
  readonly id?: Quoted;
  readonly limitMs?: number;
}

export const DESCRIPTIONS = {
  "query-time-limit": ({ limitMs }) =>
    limitMs === undefined
      ? "The query exceeded the time limit."
      : `The query did not end within ${limitMs / 1000} s, the time that this host gives one query, so it stopped and gave no rows.`,
  "online-read-busy": "The online library read queue is full.",
  "online-request-too-large":
    "The online library request exceeds the input size limit.",
  "online-record-too-large": ({ parameter }) => {
    if (parameter === "fields")
      return "One row of the result exceeds the available memory.";
    if (parameter === "sort")
      return "One sort record exceeds the available memory.";
    return "A record exceeds the online library size limit.";
  },
  "online-result-too-large":
    "The complete result exceeds the available memory.",
  "result-too-large": `The JSON response exceeds the inline limit of ${INLINE_MAX_BYTES} bytes.`,
  "export-unavailable": "This device cannot write an export file.",
  "output-error": "ZotLit could not write the export file.",
  "invalid-argument": "The command has an invalid argument.",
  "query-id-in-use": ({ id }) =>
    id
      ? `A query with the id ${literal(id)} is running in this vault.`
      : "A query with this id is running in this vault.",
  "source-unavailable": "The connected Zotero source is unavailable.",
  "library-not-found": ({ library }) =>
    library?.type === "group"
      ? `The connected Zotero source holds no group Library with the group ID ${library.groupID}.`
      : "The connected Zotero source holds no personal Library.",
  "no-library-available":
    "The connected Zotero source holds no Library of the Library Scope.",
  "database-error": "ZotLit Query could not read the Zotero database.",
  "unsupported-database-layout": ({ missing }) => {
    const summary =
      "This version of ZotLit cannot read the layout of this Zotero database.";
    if (missing === undefined || missing.length === 0) return summary;
    const gaps = missing.map(({ table, column }) =>
      column === null ? `the table ${table}` : `${table}.${column}`,
    );
    return `${summary} Missing: ${gaps.join(", ")}.`;
  },
} satisfies Record<string, string | ((facts: FailureFacts) => string)>;

export type AdapterDiagnosticCode = keyof typeof DESCRIPTIONS;

const FORM_REASONS = {
  "two-keys": "OR requires conditions with the same key.",
  "word-or-condition": "OR cannot join these two kinds of terms.",
  "excluded-in-or": "OR cannot include an excluded term.",
  "more-in-parentheses": "The parentheses contain terms outside the OR group.",
  "nested-parentheses": "An OR group cannot contain another OR group.",
  "excluded-parentheses": "A minus sign cannot exclude a group in parentheses.",
} satisfies Record<UnsupportedSearchForm, string>;

function reason({
  code,
  location,
  form,
  expected,
}: Pick<EngineDiagnostic, "code" | "location" | "form" | "expected">) {
  switch (code) {
    case "unknown-formula":
      return expected.length === 0
        ? "The request defines no formulas."
        : `Defined formulas: ${expected.map((name) => JSON.stringify(name)).join(", ")}.`;
    case "online-read-busy":
      return "Another library read is in progress.";
    case "online-record-too-large":
      return "A record exceeds the size limit.";
    case "online-request-too-large":
      return "The request exceeds the input size limit.";
    case "online-result-too-large":
      return "The result exceeds the size limit.";
    case "export-unavailable":
      return "The host cannot write a file.";
    case "result-too-large":
      return "The answer exceeds the inline size limit.";
    case "library-not-found":
    case "no-library-available":
      return "The selected library is unavailable.";
    case "search-incomplete":
      return "The results can be incomplete.";
    case "source-unavailable":
    case "database-error":
      return "The library could not be read.";
  }
  if (form) return FORM_REASONS[form];
  return location
    ? `The host could not verify a change to ${label(quote(location.argument ?? "request"))}.`
    : "The host could not verify a new request.";
}

function suggestion(
  { request, changes, omitSearch }: Correction,
  code: string,
) {
  return changes
    .map((key) => {
      if (key === "libraries") {
        const scope = request.libraries!.scope;
        return `library=${scope.mode === "all" ? "all" : scope.libraries.map(selectorKey).join(",")}`;
      }
      const value = request[key];
      if (
        code !== "unknown-collection" &&
        key === "filter" &&
        changes.length === 1 &&
        !omitSearch &&
        typeof value === "string"
      )
        return value;
      return shellArgument(
        key,
        typeof value === "string" ? value : JSON.stringify(value),
      );
    })
    .join(" ");
}

type Hint = QuerySearch["hints"][number];
type Unavailable = Extract<
  SearchIndexCoverage["state"],
  { _tag: "Unavailable" }
>;
const INDEX_NAMES: Readonly<Record<SearchIndexCoverage["index"], string>> = {
  items: "the paper index",
  units: "the annotation, note and abstract index",
};

const UNAVAILABLE: Readonly<Record<Unavailable["reason"], string>> = {
  "search-tokenizer":
    "ZotLit Resource Pack gives no search tokenizer to this device",
  "sqlite-engine": "the SQLite Engine of ZotLit Resource Pack is not available",
  index: "ZotLit could not complete the index",
};

const counted = new Intl.NumberFormat("en");

const capitalized = (text: string) =>
  text.charAt(0).toUpperCase() + text.slice(1);

function stateWords(name: string, state: SearchIndexCoverage["state"]): string {
  switch (state._tag) {
    case "Unavailable":
      return `The search cannot read ${name} on this device: ${UNAVAILABLE[state.reason]}. The rows have no match of that index.`;
    case "Building":
      return `ZotLit builds ${name} now: ${counted.format(state.done)} of ${counted.format(state.total)} records are in it. The rows come only from the records in it, and the same call gives the full answer when the index is complete.`;
    case "Ready":
      return `${capitalized(name)} can lack the latest changes of the library, so a later run can find more.`;
  }
}

function cutWords(name: string, cut: SearchCut): string {
  switch (cut.cause) {
    case "terms":
      return `The search has ${cut.terms} words, and ${name} reads only the first ${cut.limit}, so the rows can differ from the rows of all the words.`;
    case "phrase":
      return `A phrase of the search has more than ${cut.limit} words, and ${name} reads only its first ${cut.limit}, so the rows can differ from the rows of the whole phrase.`;
    case "matches":
      return `${capitalized(name)} has more matches than this search read, so rows can be missing.`;
  }
}

function operator(hint: Hint) {
  const { text } = hint;
  return hint.kind === "skipped"
    ? "The search reads an OR with no word or condition on one side as nothing."
    : text === "AND" || text === "NOT"
      ? `The search reads ${text} as a word to find, not as an operator.`
      : `The search reads ${text} as punctuation, not as an operator.`;
}
const NO_COPY_REASON = {
  "never-synced": "The library has never synced.",
  syncing: "The first sync is in progress.",
  refused: "Zotero refused the key for the last sync.",
  failed: "The library copy is missing or unreadable.",
  outdated: "The copy has an older storage format.",
} as const;

export const CLI_ARGUMENTS_SHAPE =
  "The arguments must be an object that maps each parameter name to a text value.";

export const ENGINE_CODES = {
  "duplicate-library": "The same library occurs twice.",
  "invalid-group": "A group needs one scalar value per record or list entry.",
  "invalid-path": "The field path is invalid.",
  "unknown-field": "The dataset has no such field.",
  "unknown-path": "The dataset has no such path.",
  "unsortable-field": "The sort needs a field with one value.",
  "invalid-limit": "The limit must be a positive integer.",
  "invalid-search": "The search has invalid terms or operators.",
  "relevance-without-search": "The sort needs a different search.",
  "matches-without-search": "The field needs a different search.",
  "match-without-search": "The filter needs a different search.",
  "invalid-filter": "The filter expression is invalid.",
  "unfilterable-field": "The filter cannot read this field.",
  "unknown-function": "The function is unavailable for this value.",
  "unknown-property": "The value has no such property.",
  "wrong-argument-count":
    "The function received the wrong number of arguments.",
  "wrong-argument-type": "An argument has the wrong type.",
  "wrong-operand-type": "The operator cannot compare or combine these types.",
  "invalid-context": "The context needs an Indexed Key.",
  "unbound-context": "The request lacks a required context record.",
  "invalid-formula-name": "The formula name is invalid.",
  "invalid-formula-result": "The formula gives an unsupported value.",
  "unknown-formula": "The request does not define this formula.",
  "formula-cycle": "The formulas read each other in a cycle.",
  "reads-faulted-formula": "The expression reads a formula with a mistake.",
  "unsupported-regexp": "The regular expression uses an unsupported feature.",
} satisfies Record<ItemQueryError["code"], string>;

type Warning = QuerySummary["warnings"][number];
export const WARNING_CODES = {
  "unknown-collection": "No selected library has this collection path.",
  "key-outside-target-libraries": "The key belongs to another library.",
  "unused-formula": "The request defines a formula that it does not read.",
  "always-true": "The comparison is always true.",
  "never-true": "The comparison is never true.",
} satisfies Record<Warning["code"], string>;

type Fault = ItemQueryError["fault"];
type EngineFacts = Pick<ItemQueryError, "code" | "location"> & {
  empty: boolean;
  fault:
    | Exclude<Fault, { kind: "plain" | "reads-faulted-formula" | "unknown" }>
    | Pick<
        Extract<Fault, { kind: "plain" }>,
        "kind" | "regexp" | "form" | "indexAdvice"
      >
    | { kind: "reads-faulted-formula"; name: string }
    | Pick<Extract<Fault, { kind: "unknown" }>, "kind" | "role" | "name">;
} & Pick<EngineDiagnostic, "excerpt">;

function engineMessage({
  fault,
  code,
  excerpt,
  location,
  empty,
}: EngineFacts): string {
  switch (fault.kind) {
    case "plain":
      if (fault.regexp === "invalid")
        return "The regular expression is invalid.";
      if (fault.regexp)
        return `ZotLit Query does not run this regular expression because ${regexpRule(fault.regexp)}.`;
      if (fault.form && excerpt)
        return `The part ${literal(quote(excerpt.at))} of the search ${SEARCH_FORMS[fault.form].says}.`;
      if (code === "matches-without-search")
        return "The requested field needs a search with at least one word.";
      if (code === "relevance-without-search")
        return "Sorting by relevance needs a search with at least one word.";
      if (code === "invalid-search" && empty) return "The search is empty.";
      if (code === "invalid-search" && !fault.indexAdvice)
        return "The year condition needs a year or a range of years.";
      break;
    case "syntax":
      return `Found ${fault.fault.found === null ? "end of filter" : literal(quote(fault.fault.found))} where the filter takes ${fault.fault.expected.join(", ")}.`;
    case "unknown":
      if (fault.role === "formula")
        return `${literal(quote(excerpt?.at ?? fault.name))} reads the Formula ${literal(quote(fault.name))}, which the request does not define.`;
      if (fault.role === "custom-field")
        return `The library has no custom field named ${literal(quote(fault.name))}.`;
      return `${literal(quote(fault.name))} — ${ENGINE_CODES[code]}`;
    case "formula-cycle":
      return `The Formulas read each other in a cycle: ${fault.chain.map((name) => `formula.${label(quote(name))}`).join(" → ")}.`;
    case "reads-faulted-formula":
      return `${location.argument === "filter" ? "The filter" : `formula.${label(quote(location.path ?? ""))}`} reads formula.${label(quote(fault.name))}, which has a mistake.`;
    case "arity":
      return `${label(quote(fault.callee.name))} received ${fault.given} arguments. ${ENGINE_CODES[code]}`;
    case "argument-type":
      return `Argument ${fault.index + 1} of ${label(quote(fault.callee.name))} has type ${label(quote(fault.found))}. The function takes ${label(quote(fault.expected))} there.`;
    case "operand-type":
      return operandMessage(
        fault.operator,
        fault.operands.map((o) => o.type),
      );
    case "custom-key":
      return "A custom field name must be a quoted string.";
    case "formula-name":
    case "formula-result":
    case "group":
    case "unreadable":
      return `${literal(quote(fault.name))} — ${ENGINE_CODES[code]}`;
  }
  return ENGINE_CODES[code];
}

interface WarningFacts {
  readonly code: Warning["code"];
  readonly value: Quoted;
  readonly library: Quoted;
  readonly comparison?: Warning[typeof COMPARISON];
}

function warningMessage({ code, value, library, comparison }: WarningFacts) {
  switch (code) {
    case "unused-formula":
      return `The request defines formula.${label(value)} and reads it nowhere, so the query does not compute it.`;
    case "key-outside-target-libraries":
      return `Indexed Key ${literal(value)} names ${/^(?:personal|group:\d+)$/u.test(library.value) ? library.value : literal(library)}, which is outside the Target Libraries.`;
    case "unknown-collection":
      return `Collection path ${literal(value)} was not found in the selected Libraries.`;
    case "always-true":
    case "never-true":
      return comparison ? comparisonMessage(comparison) : WARNING_CODES[code];
  }
}

interface Argument {
  parameter: Quoted;
  path: Quoted;
  value?: Quoted;
  unknown: boolean;
  empty: boolean;
  allowed: readonly Quoted[];
}

function argumentMessage({
  parameter,
  path,
  value,
  unknown,
  empty,
  allowed,
}: Argument) {
  const name = label(parameter);
  if (unknown && path.value !== parameter.value)
    return `Unknown property '${label(path)}'.`;
  if (unknown) return `Unknown parameter '${name}'.`;
  if (empty) return `${label(path)} is empty.`;
  if (parameter.value === "format" && value) {
    if (value.value === "csv" || value.value === "tsv")
      return `The ${value.value} format requires an output file.`;
    return `format '${label(value)}' is not an output format.`;
  }
  if (parameter.value === "library")
    return `${label(path)} must identify a library. A selector is personal or group:<groupID>.`;
  if (parameter.value === "limit")
    return "The limit must be a positive integer or all.";
  if (parameter.value === "id") return "The query id is missing or invalid.";
  if (allowed.length > 0)
    return `${label(path)} must be one of ${allowed.map(label).join(", ")}.`;
  return `${label(path)} is missing or invalid.`;
}

const UNKNOWN = {
  tag: "No Target Library has the tag",
  collection: "No Target Library has the collection",
  author: "No Target Library has a creator named",
  type: "Zotero has no item type",
  color: "ZotLit has no color named",
};

type BaseLine =
  | ["adapter", AdapterDiagnosticCode, FailureFacts]
  | [
      "replica",
      "invalid-argument" | "internal-error" | "invalid-id" | "query-id-in-use",
    ]
  | ["no-copy", keyof typeof NO_COPY_REASON]
  | ["duplicate-selector", Quoted]
  | ["argument", Argument]
  | ["cloud-argument"]
  | ["engine", EngineFacts]
  | ["warning", WarningFacts]
  | ["search-unavailable", Quoted]
  | ["formula-search", Quoted]
  | ["schema-unavailable"]
  | ["similar", readonly Quoted[]]
  | ["excerpt", Quoted]
  | ["marker", number, number]
  | ["index-state", SearchIndexCoverage["index"], SearchIndexCoverage["state"]]
  | ["index-cut", SearchIndexCoverage["index"], SearchCut]
  | ["unknown-search-value", keyof typeof UNKNOWN, Quoted, boolean]
  | ["operator", Hint]
  | ["condition-operator", Hint["text"]]
  | ["conditions-only"]
  | ["no-correction", Parameters<typeof reason>[0]]
  | ["correction", Correction, string]
  | ["narrow-query"];

type Entry<T> = T extends [infer Code, ...infer Params]
  ? { readonly code: Code; readonly params: Params }
  : never;
type Line = BaseLine | ["in-formula" | "at", Quoted, Diagnostic];
export type Diagnostic =
  | Entry<BaseLine>
  | {
      readonly code: "in-formula" | "at";
      readonly params: [Quoted, Diagnostic];
    };

export function line(...input: Line): Diagnostic;
export function line(code: Line[0], ...params: unknown[]) {
  return { code, params };
}

function render({ code, params }: Diagnostic): string {
  switch (code) {
    case "adapter": {
      const describe = DESCRIPTIONS[params[0]];
      return typeof describe === "string" ? describe : describe(params[1]);
    }
    case "replica":
      if (params[0] === "invalid-id") return "The id of the read is invalid.";
      if (params[0] === "query-id-in-use")
        return "Another read with the id of this read runs on the replica.";
      return params[0] === "invalid-argument"
        ? CLI_ARGUMENTS_SHAPE
        : "ZotLit Query failed with an internal error of the replica.";
    case "no-copy":
      return `The replica holds no copy of the library. ${NO_COPY_REASON[params[0]]}`;
    case "duplicate-selector":
      return `library names ${literal(params[0])} twice.`;
    case "argument":
      return argumentMessage(params[0]);
    case "cloud-argument":
      return "The cloud query accepts only the arguments in the guide.";
    case "engine":
      return engineMessage(params[0]);
    case "warning":
      return warningMessage(params[0]);
    case "in-formula":
      return `In formula.${label(params[0])}: ${render(params[1])}`;
    case "formula-search":
      return `Formula ${literal(params[0])} cannot read a search match.`;
    case "search-unavailable":
      return `This library cannot use the supplied value of ${label(params[0])}.`;
    case "schema-unavailable":
      return "The source schema is unavailable for this field.";
    case "at":
      return `${label(params[0])} — ${render(params[1])}`;
    case "similar":
      return `Similar custom fields: ${params[0].map(literal).join(", ")}.`;
    case "excerpt":
      return literal(params[0]);
    case "marker":
      return " ".repeat(params[0]) + "^".repeat(Math.max(1, params[1]));
    case "index-state":
      return stateWords(INDEX_NAMES[params[0]], params[1]);
    case "index-cut":
      return cutWords(INDEX_NAMES[params[0]], params[1]);
    case "unknown-search-value":
      return `${UNKNOWN[params[0]]} ${literal(params[1])}, so ${params[2] ? "-" : ""}${params[0]}:${label(params[1])} ${params[2] ? "removes no row" : "holds for no row"}.`;
    case "operator":
      return operator(params[0]);
    case "condition-operator":
      return `The search cannot use ${params[0]} as an operator here.`;
    case "conditions-only":
      return "This library supports search conditions only. The results can be incomplete.";
    case "no-correction":
      return `No correction. ${reason(params[0])}`;
    case "narrow-query":
      return TIME_LIMIT_HINTS.hint;
    case "correction": {
      const hint = `${params[0].omitSearch ? "Omit search. " : ""}Try: ${suggestion(params[0], params[1])}`;
      return hint;
    }
  }
}

export const REPORT_ORDER = ["message", "hint"] as const;

export function reportLines(
  message: Diagnostic,
  hint: Diagnostic,
  notes: readonly Diagnostic[] = [],
): Reply["report"] {
  const ends = { message, hint };
  const [first, last] = REPORT_ORDER;
  return [ends[first], ...notes, ends[last]];
}

export function problem<C extends string>(
  code: C,
  message: Diagnostic,
): Reply<C> {
  return describe(
    {
      code,
      severity: "error",
      found: "",
      expected: [],
      suggestions: [],
    },
    message,
  );
}

export function noCorrectionHint({
  code,
  location,
  form,
  expected,
}: Parameters<typeof reason>[0]) {
  return line("no-correction", {
    code,
    ...(location && { location }),
    ...(form && { form }),
    expected,
  });
}

export function describe<C extends string>(
  facts: Facts<C>,
  message: Diagnostic,
  notes: readonly Diagnostic[] = [],
): Reply<C> {
  const hint =
    facts.code === "query-time-limit"
      ? line("narrow-query")
      : noCorrectionHint(facts);
  const { excerpt } = facts;
  const lines: Diagnostic[] = [];
  if (excerpt) {
    const { before, at, after } = excerpt;
    const width = (s: string) =>
      JSON.stringify(JSON.stringify(s).slice(1, -1)).length - 2;
    lines.push(
      line("excerpt", quote(before + at + after)),
      line("marker", 2 + width(before), width(at)),
    );
  }
  return {
    ...facts,
    message,
    hint,
    report: reportLines(message, hint, [...lines, ...notes]),
  };
}

function engineFault(fault: Fault): EngineFacts["fault"] {
  switch (fault.kind) {
    case "plain": {
      const { kind, regexp, form, indexAdvice } = fault;
      return {
        kind,
        ...(regexp !== undefined && { regexp }),
        ...(form && { form }),
        ...(indexAdvice && { indexAdvice }),
      };
    }
    case "unknown":
      return { kind: fault.kind, role: fault.role, name: fault.name };
    case "reads-faulted-formula":
      return { kind: fault.kind, name: fault.name };
    default:
      return fault;
  }
}

type EngineFailure = Pick<
  ItemQueryError,
  "fault" | "code" | "location" | "argumentText"
> & {
  readonly diagnostic: Facts<ItemQueryError["code"]>;
};

export function engineReply(error: EngineFailure) {
  const { diagnostic, fault, code, location, argumentText } = error;
  const notes: Diagnostic[] = [];
  if (
    fault.kind === "unknown" &&
    fault.role === "custom-field" &&
    diagnostic.suggestions.length > 1
  )
    notes.push(line("similar", diagnostic.suggestions.map(quote)));
  const message = line("engine", {
    code,
    location,
    fault: engineFault(fault),
    empty: argumentText?.trim() === "",
    ...(diagnostic.excerpt && { excerpt: diagnostic.excerpt }),
  });
  const { argument, path } = location;
  return describe(
    diagnostic,
    argument === "formulas" && path
      ? line("in-formula", quote(path), message)
      : message,
    notes,
  );
}

export function formulaReplies(faults: FormulaDiagnostics) {
  return nameDictionary(
    Object.entries(faults).map(([name, diagnostic]) => {
      const { [FORMULA_FAULT]: fault, ...facts } = diagnostic;
      const message = line("engine", {
        code: facts.code,
        location: { argument: "formulas", path: name },
        fault: engineFault(fault),
        empty: false,
        ...(facts.excerpt && { excerpt: facts.excerpt }),
      });
      return [
        name,
        describe(
          facts,
          fault.kind === "reads-faulted-formula"
            ? message
            : line("in-formula", quote(name), message),
        ),
      ] as const;
    }),
  );
}

export function warningReply(source: Warning) {
  const { code, found, expected } = source;
  return describe(
    source,
    line("warning", {
      code,
      value: quote(found),
      library: quote(expected[0] ?? ""),
      ...(source[COMPARISON] && { comparison: source[COMPARISON] }),
    }),
  );
}

export function serializeReply<C extends string>({
  corrections,
  replica,
  ...facts
}: Reply<C>): EngineDiagnostic<C> {
  const status =
    replica &&
    (replica.state === "refused" ||
    replica.state === "failed" ||
    replica.state === "outdated"
      ? {
          state: replica.state,
          reason: NO_COPY_REASON[replica.state],
          copy: null,
        }
      : replica);
  return {
    ...facts,
    ...(status && { replica: status }),
    message: render(facts.message),
    hint: render(facts.hint),
    report: facts.report.map(render),
    suggestions:
      corrections?.map((change) => suggestion(change, facts.code)) ??
      facts.suggestions,
  };
}
