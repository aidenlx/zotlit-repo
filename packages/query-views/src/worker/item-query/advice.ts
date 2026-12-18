import { Effect } from "effect";

import { checkQuery, shellArgument } from "@zotlit/item-query";
import type { Diagnostic } from "@zotlit/item-query";
import { selectorKey } from "@zotlit/zotero-reads/contract/library-scope.ts";
import type { DecodedQuery } from "@zotlit/zotero-reads/contract/query-codec.ts";

import { CLI_DATASETS } from "./datasets.ts";

export const HOST = {
  index: {
    fileExport: true,
    plugin: true,
    context: true,
    annotationImages: true,
    cancellation: true,
    largeResult:
      "Run the query with output=<absolute-path> to write the complete response to a new JSON file, or reduce the fields or limit.",
  },
  none: {
    fileExport: false,
    plugin: false,
    context: false,
    annotationImages: false,
    cancellation: false,
    largeResult:
      "Request fewer fields, add a filter or reduce the limit, then run the query again.",
  },
} as const;

export type WordSearch = keyof typeof HOST;

export type Host = (typeof HOST)[WordSearch];

export function supportsArgument(mode: WordSearch, key: string) {
  const host = HOST[mode];
  switch (key) {
    case "this-item":
    case "this-attachment":
      return host.context;
    case "output":
    case "format":
      return host.fileExport;
    case "id":
      return host.cancellation;
    case "vault":
      return host.plugin;
    default:
      return true;
  }
}

export type Edit =
  | "libraries"
  | "fields"
  | "sort"
  | "filter"
  | "formulas"
  | "search"
  | "group"
  | "from";
export interface Correction {
  readonly request: DecodedQuery;
  readonly changes: readonly Edit[];
  readonly customFields?: readonly string[] | undefined;
  readonly omitSearch?: true;
}
export type Replay<R> = (
  query: DecodedQuery,
) => Effect.Effect<boolean, never, R>;

export interface Advice<D extends Diagnostic> {
  readonly diagnostic: Omit<D, "hint" | "suggestions">;
  readonly hint: readonly Correction[] | null;
}

export function advice<D extends Diagnostic>(
  diagnostic: D,
  corrections: readonly Correction[] = [],
): Advice<D> {
  const { hint: _hint, suggestions: _suggestions, ...facts } = diagnostic;
  return {
    diagnostic: facts,
    hint: corrections.length > 0 ? corrections : null,
  };
}

function render({ request, changes, omitSearch }: Correction, code: string) {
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

function reason({
  code,
  location,
  form,
  expected,
}: Pick<Diagnostic, "code" | "location" | "form" | "expected">) {
  switch (code) {
    case "unknown-formula":
      return expected.length === 0
        ? "The request defines no formulas."
        : `Defined formulas: ${expected.join(", ")}.`;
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
  if (form) return `The search form ${form} is invalid.`;
  return location
    ? `The host could not verify a change to ${location.argument}.`
    : "The host could not verify a new request.";
}

export function noCorrection<Code extends string>(
  diagnostic: Omit<Diagnostic<Code>, "hint" | "suggestions">,
): Diagnostic<Code> {
  const hint = `No correction. ${reason(diagnostic)}`;
  return {
    ...diagnostic,
    hint,
    suggestions: [],
    report: [...diagnostic.report.slice(0, -1), hint],
  };
}

export function checkedAdvice<D extends Diagnostic, R>(
  mode: WordSearch,
  { diagnostic, hint: candidates }: Advice<D>,
  replay: Replay<R>,
): Effect.Effect<Diagnostic<D["code"]>, never, R> {
  return Effect.gen(function* () {
    const valid: Correction[] = [];
    for (const correction of candidates ?? []) {
      const { request } = correction;
      if (
        request.format !== "json" ||
        request.output !== undefined ||
        (!HOST[mode].context && request.context !== undefined) ||
        (!HOST[mode].cancellation && request.id !== undefined) ||
        checkQuery(
          CLI_DATASETS[request.from].dataset,
          { ...request, customFields: correction.customFields },
          mode === "index",
        )
      )
        continue;
      if (yield* replay(request)) valid.push(correction);
    }
    const first = valid[0];
    if (!first) return noCorrection<D["code"]>(diagnostic);
    const suggestions = valid.map((c) => render(c, diagnostic.code));
    const hint = first.omitSearch
      ? `Omit search. Try: ${suggestions[0]}`
      : `Try: ${suggestions[0]}`;
    return {
      ...diagnostic,
      hint,
      suggestions,
      report: [...diagnostic.report.slice(0, -1), hint],
    };
  });
}
