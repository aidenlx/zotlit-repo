import type { ItemQueryLayoutError } from "@zotlit/db/item-query";
import type {
  Diagnostic as EngineDiagnostic,
  ItemQueryError,
  ReportedFault,
  FormulaDiagnostics,
  QuerySearch,
  QuerySummary,
  SearchIndexCoverage,
  UnreadPaper,
} from "@zotlit/item-query";
import {
  COMPARISON,
  REPORTED_FAULT,
  nameDictionary,
  comparisonMessage,
  shellArgument,
  faultMessage,
} from "@zotlit/item-query";
import type { UnsupportedSearchForm } from "@zotlit/shared/search-string";
import type { LibrarySelector } from "@zotlit/zotero-reads/contract/library-scope.ts";
import { selectorKey } from "@zotlit/zotero-reads/contract/library-scope.ts";

import type { Correction } from "./advice.ts";
import { CLI_DATASETS } from "./datasets.ts";
import type { SearchCut } from "./search-cut.ts";

type Facts<C extends string> = Omit<
  EngineDiagnostic<C>,
  "message" | "report" | "hint"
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

export const LIMIT_HINTS = {
  memory: "Shorten the lists or text in the query, or simplify the formula.",
  time: "Narrow the query with a more specific condition, one Library or fewer rows.",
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
  "query-memory-limit":
    "The query stopped because a list or text value exceeded the memory limit.",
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

function suggestion({ request, changes }: Correction, code: string) {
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
  pages: "the index of the PDF pages",
  citations: "the citations in the PDFs",
};

const UNAVAILABLE: Readonly<Record<Unavailable["reason"], string>> = {
  "search-tokenizer":
    "ZotLit Resource Pack gives no search tokenizer to this device",
  "sqlite-engine": "the SQLite Engine of ZotLit Resource Pack is not available",
  index: "ZotLit could not complete the index",
  "pdf-text": "it keeps no text of the PDFs",
};

const counted = new Intl.NumberFormat("en");

const capitalized = (text: string) =>
  text.charAt(0).toUpperCase() + text.slice(1);

function stateWords(name: string, state: SearchIndexCoverage["state"]): string {
  switch (state._tag) {
    case "Unavailable":
      return `The search cannot read ${name}: ${UNAVAILABLE[state.reason]}. The rows have no match of that index.`;
    case "Building":
      return `ZotLit builds ${name} now: ${counted.format(state.done)} of ${counted.format(state.total)} records are in it. The rows come only from the records in it, and the same call gives the full answer when the index is complete.`;
    case "Ready":
      return `${capitalized(name)} can lack the latest changes of the library, so a later run can find more.`;
  }
}

export const READING_SETTING =
  '"Read PDFs for search" in the ZotLit settings of this vault';

export const TEXT_SYNC_OFF =
  "The sync of PDF text to ZotLit Cloud is off, so ZotLit Cloud has no text of the PDFs.";
export const TEXT_SYNC_SETTING =
  '"Search PDFs on your phone and in connected AI programs" in the ZotLit settings of Obsidian on the computer that has Zotero. The switch shows only there, while the user is signed in to ZotLit and "Library source" is "Zotero on this computer".';

function readingOffWords(pdfsReadBefore: number): string {
  const covered =
    pdfsReadBefore === 0
      ? "so the search did not look in the pages of any PDF"
      : `so the search looked only in the pages of the PDFs that it read before (${counted.format(pdfsReadBefore)})`;
  return `ZotLit does not read PDFs in this vault, ${covered}.`;
}

function citationWords(state: SearchIndexCoverage["state"]): string {
  if (state._tag !== "Unavailable")
    return "ZotLit still reads the PDFs or the citations in them, so a later run of cites: or citedby: can find more.";
  return state.reason === "pdf-text"
    ? "cites: and citedby: need the citations in the PDFs, which ZotLit finds on a computer. The library that answered has none, so the search cannot tell which papers cite another."
    : "ZotLit could not read the citations in the PDFs, so the search cannot tell which papers cite another.";
}

function citingCountWords(state: SearchIndexCoverage["state"]): string {
  if (state._tag !== "Unavailable")
    return "ZotLit still reads the PDFs or the citations in them, so a later run can give a higher citingPaperCount.";
  return state.reason === "pdf-text"
    ? "citingPaperCount needs the citations in the PDFs, which ZotLit finds on a computer. The library that answered has none, so the field is null in each row."
    : "ZotLit could not read the citations in the PDFs, so citingPaperCount is null in each row.";
}

function cutWords(name: string, cut: SearchCut): string {
  switch (cut.cause) {
    case "terms":
      return `The search has ${cut.terms} words, and ${name} reads only the first ${cut.limit}, so the rows can differ from the rows of all the words.`;
    case "phrase":
      return `A phrase of the search has more than ${cut.limit} words, and ${name} reads only its first ${cut.limit}, so the rows can differ from the rows of the whole phrase.`;
    case "run":
      return `A word of the search, or a text with no spaces, has more than ${cut.limit} parts, and ${name} reads only its first ${cut.limit}, so the rows can differ from the rows of the whole text. Each Chinese or Japanese character is one part.`;
    case "matches":
      return `${capitalized(name)} can have more matches than this search read, so rows can be missing.`;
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

type Fault = ReportedFault["fault"];
type EngineFacts = Pick<ItemQueryError, "location"> & {
  dataset: keyof typeof CLI_DATASETS;
  fault:
    | Exclude<Fault, { kind: "unknown" }>
    | (Omit<
        Extract<Fault, { kind: "unknown" }>,
        "customFields" | "formulas"
      > & { readonly dotted: boolean });
} & Pick<EngineDiagnostic, "excerpt">;

function engineMessage({
  fault,
  dataset,
  location,
  excerpt,
}: EngineFacts): string {
  switch (fault.kind) {
    case "unknown":
      if (fault.role === "formula")
        return fault.name === ""
          ? "The formula reference has no name."
          : `${literal(quote(excerpt?.at ?? fault.name))} reads the Formula ${literal(quote(fault.name))}, which the request does not define.`;
      return faultMessage(fault, CLI_DATASETS[dataset].dataset);
    case "formula-cycle":
      return `The Formulas read each other in a cycle: ${fault.chain.map((name) => `formula.${label(quote(name))}`).join(" → ")}.`;
    case "reads-faulted-formula":
      return `${location.argument === "filter" ? "The filter" : `formula.${label(quote(location.path ?? ""))}`} reads formula.${label(quote(fault.name))}, which has a mistake.`;
    case "formula-name":
      return `The Formula name ${literal(quote(fault.name))} is not an identifier.`;
    case "formula-result":
      return `formula.${label(quote(fault.name))} gives a ${fault.found}. A Formula gives a boolean, a number, a string, a list, or a date.`;
    default:
      return faultMessage(fault, CLI_DATASETS[dataset].dataset);
  }
}

type WarningFacts =
  | {
      code: "always-true" | "never-true";
      comparison: Parameters<typeof comparisonMessage>[0];
    }
  | { code: "key-outside-target-libraries"; value: Quoted; library: Quoted }
  | { code: "unused-formula" | "unknown-collection"; value: Quoted };

function warningMessage(facts: WarningFacts): string {
  switch (facts.code) {
    case "unused-formula":
      return `The request defines formula.${label(facts.value)} and reads it nowhere, so the query does not compute it.`;
    case "key-outside-target-libraries": {
      const { value, library } = facts;
      return `Indexed Key ${literal(value)} names ${/^(?:personal|group:\d+)$/u.test(library.value) ? library.value : literal(library)}, which is outside the Target Libraries.`;
    }
    case "unknown-collection":
      return `Collection path ${literal(facts.value)} was not found in the selected Libraries.`;
    case "always-true":
    case "never-true":
      return comparisonMessage(facts.comparison);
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
  cites: "No Target Library has a paper with the citation key or item key",
  citedby: "No Target Library has a paper with the citation key or item key",
};

const UNREAD: Readonly<Record<UnreadPaper, string>> = {
  "no-pdf": "The paper has no PDF",
  "no-text": "The PDF of the paper has no text that ZotLit read",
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
  | ["formula-search", Quoted]
  | ["schema-unavailable"]
  | ["similar", readonly Quoted[]]
  | ["excerpt", Quoted]
  | ["marker", number, number]
  | ["index-state", SearchIndexCoverage["index"], SearchIndexCoverage["state"]]
  | ["reading-off", number]
  | ["text-sync-off"]
  | ["citing-count-state", SearchIndexCoverage["state"]]
  | ["index-cut", SearchIndexCoverage["index"], SearchCut]
  | ["unknown-search-value", keyof typeof UNKNOWN, Quoted, boolean]
  | ["unread-paper", Quoted, UnreadPaper]
  | ["operator", Hint]
  | ["no-correction", Parameters<typeof reason>[0]]
  | ["correction", Correction, string]
  | ["turn-on-reading"]
  | ["turn-on-text-sync"]
  | ["reduce-memory"]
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
      return params[0] === "citations"
        ? citationWords(params[1])
        : stateWords(INDEX_NAMES[params[0]], params[1]);
    case "reading-off":
      return readingOffWords(params[0]);
    case "text-sync-off":
      return `${TEXT_SYNC_OFF} The search did not look in the pages of any PDF.`;
    case "citing-count-state":
      return citingCountWords(params[0]);
    case "index-cut":
      return cutWords(INDEX_NAMES[params[0]], params[1]);
    case "unknown-search-value":
      return `${UNKNOWN[params[0]]} ${literal(params[1])}, so ${params[2] ? "-" : ""}${params[0]}:${label(params[1])} ${params[2] ? "removes no row" : "holds for no row"}.`;
    case "unread-paper":
      return `${UNREAD[params[1]]}, so ZotLit cannot tell which papers citedby:${label(params[0])} finds.`;
    case "operator":
      return operator(params[0]);
    case "no-correction":
      return `No correction. ${reason(params[0])}`;
    case "turn-on-reading": {
      const hint = `Turn on ${READING_SETTING}, with the plugin ZotLit Reader installed and turned on. Search again after ZotLit has read the PDFs.`;
      return hint;
    }
    case "turn-on-text-sync": {
      const hint = `Ask the user to turn on ${TEXT_SYNC_SETTING} Search again after ZotLit has uploaded the text of the PDFs.`;
      return hint;
    }
    case "reduce-memory":
      return LIMIT_HINTS.memory;
    case "narrow-query":
      return LIMIT_HINTS.time;
    case "correction": {
      const hint = `Try: ${suggestion(params[0], params[1])}`;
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
      : facts.code === "query-memory-limit"
        ? line("reduce-memory")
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
    case "plain":
      return { kind: fault.kind, reason: fault.reason };
    case "unknown": {
      const {
        customFields: _customFields,
        formulas: _formulas,
        ...facts
      } = fault;
      return { ...facts, dotted: fault.dotted === true };
    }
    case "reads-faulted-formula":
      return { kind: fault.kind, name: fault.name };
    default:
      return fault;
  }
}

type EngineFailure = Pick<ItemQueryError, "fault" | "dataset" | "location"> & {
  readonly diagnostic: Facts<ItemQueryError["code"]>;
};

export function engineReply(error: EngineFailure) {
  const { diagnostic, fault, dataset, location } = error;
  const notes: Diagnostic[] = [];
  if (
    fault.kind === "unknown" &&
    fault.role === "custom-field" &&
    diagnostic.suggestions.length > 1
  )
    notes.push(line("similar", diagnostic.suggestions.map(quote)));
  const message = line("engine", {
    dataset: dataset.id,
    location,
    fault: engineFault(fault),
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

export function formulaReplies(
  faults: FormulaDiagnostics,
  dataset: EngineFacts["dataset"],
) {
  return nameDictionary(
    Object.entries(faults).map(([name, diagnostic]) => {
      const {
        [REPORTED_FAULT]: { fault },
        ...facts
      } = diagnostic;
      const message = line("engine", {
        dataset,
        location: { argument: "formulas", path: name },
        fault: engineFault(fault),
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

function warningLine(source: Warning): Diagnostic {
  const { code, found, expected } = source;
  switch (code) {
    case "always-true":
    case "never-true":
      return line("warning", { code, comparison: source[COMPARISON] });
    case "key-outside-target-libraries":
      return line("warning", {
        code,
        value: quote(found),
        library: quote(expected[0]!),
      });
    case "unused-formula":
    case "unknown-collection":
      return line("warning", { code, value: quote(found) });
  }
}

export function warningReply(source: Warning) {
  const { argument, path } = source.location ?? {};
  const message = warningLine(source);
  return describe(
    source,
    argument === "formulas" &&
      path !== undefined &&
      source.code !== "unused-formula"
      ? line("in-formula", quote(path), message)
      : message,
  );
}

function reportedFault(
  { code, params }: Diagnostic,
  inFormula?: string,
): ReportedFault | undefined {
  const within = inFormula === undefined ? {} : { inFormula };
  switch (code) {
    case "in-formula":
      return reportedFault(params[1], params[0].value);
    case "engine": {
      const [{ fault, dataset }] = params;
      const { customPrefix } = CLI_DATASETS[dataset].dataset;
      return { fault, customPrefix, ...within };
    }
    case "formula-search":
      return {
        fault: { kind: "plain", reason: ["match-place", null] },
        customPrefix: "",
        inFormula: params[0].value,
      };
    default:
      return undefined;
  }
}

function comparisonOf({
  code,
  params,
}: Diagnostic): EngineDiagnostic[typeof COMPARISON] {
  if (code === "in-formula") return comparisonOf(params[1]);
  return code === "warning" && "comparison" in params[0]
    ? params[0].comparison
    : undefined;
}

export function serializeReply<C extends string>({
  corrections,
  replica,
  ...facts
}: Reply<C>): EngineDiagnostic<C> {
  const fault = reportedFault(facts.message);
  const comparison = comparisonOf(facts.message);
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
    ...(fault && { [REPORTED_FAULT]: fault }),
    ...(comparison && { [COMPARISON]: comparison }),
    message: render(facts.message),
    hint: render(facts.hint),
    report: facts.report.map(render),
    suggestions:
      corrections?.map((change) => suggestion(change, facts.code)) ??
      facts.suggestions,
  };
}
