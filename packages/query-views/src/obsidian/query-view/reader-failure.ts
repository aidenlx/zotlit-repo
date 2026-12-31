import type { AdapterDiagnosticCode } from "#worker/item-query/contract.ts";
import type { QueryViewResult } from "#worker/item-query/query-view.ts";

import { regex } from "@zotlit/config/regex";
import type {
  Diagnostic,
  ItemQueryErrorCode,
  ReportedFault,
} from "@zotlit/item-query";
import { COMPARISON, REPORTED_FAULT } from "@zotlit/item-query";
import { comparisonText } from "@zotlit/obsidian-kit/query-fault-text.ts";
import { readerText } from "@zotlit/obsidian-kit/reader-diagnostic.ts";
import type { ReaderDiagnosticSource } from "@zotlit/obsidian-kit/reader-diagnostic.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import {
  faultLine,
  faultText as searchFaultText,
} from "#core/search-input/fault.ts";

export interface LibraryRead {
  readonly state: "loading" | "ready" | "degraded";
  readonly dbFileMissing: boolean;
}

export type ViewFailureCode =
  | AdapterDiagnosticCode
  | ItemQueryErrorCode
  | "query-failed"
  | "vault-filter-nested"
  | "vault-filter-mixed";

export type ViewDiagnostic = ReaderDiagnosticSource & {
  readonly code: ViewFailureCode;
  readonly location?: Diagnostic["location"];
  readonly found?: string;
};

const FAILURE_MESSAGES = {
  online_library_read_large_request: m.online_library_read_large_request,
  online_library_read_queue_full: m.online_library_read_queue_full,
  online_library_read_large_record: m.online_library_read_large_record,
  query_view_failure_library_loading: m.query_view_failure_library_loading,
  query_view_failure_library_unavailable:
    m.query_view_failure_library_unavailable,
  query_view_failure_database_missing: () =>
    m.query_view_failure_database_missing({
      view: m.library_view_name(),
      action: m.library_view_locate(),
    }),
  query_view_failure_read_error: m.query_view_failure_read_error,
  query_view_failure_layout: m.query_view_failure_layout,
  query_view_failure_no_library: m.query_view_failure_no_library,
  query_view_failure_library_not_found: m.query_view_failure_library_not_found,
  query_view_failure_too_large: m.query_view_failure_too_large,
  query_view_failure_internal: m.query_view_failure_internal,
  query_fault_memory: m.query_fault_memory,
  query_fault_time: m.query_fault_time,
} satisfies Record<string, () => string>;

type FailureMessageKey = keyof typeof FAILURE_MESSAGES;

export type ReaderFailure =
  | { readonly kind: "message"; readonly key: FailureMessageKey }
  | { readonly kind: "query-text" };

const message = (key: FailureMessageKey): ReaderFailure => ({
  kind: "message",
  key,
});

function sourceUnavailable(library: LibraryRead): FailureMessageKey {
  if (library.dbFileMissing) return "query_view_failure_database_missing";
  return library.state === "loading"
    ? "query_view_failure_library_loading"
    : "query_view_failure_library_unavailable";
}

export function readerFailure(
  code: ViewFailureCode,
  library: LibraryRead,
): ReaderFailure {
  switch (code) {
    case "source-unavailable":
      return message(sourceUnavailable(library));
    case "database-error":
      return message("query_view_failure_read_error");
    case "unsupported-database-layout":
      return message("query_view_failure_layout");
    case "no-library-available":
      return message("query_view_failure_no_library");
    case "library-not-found":
      return message("query_view_failure_library_not_found");
    case "online-read-busy":
      return message("online_library_read_queue_full");
    case "online-request-too-large":
      return message("online_library_read_large_request");
    case "online-record-too-large":
      return message("online_library_read_large_record");
    case "online-result-too-large":
    case "result-too-large":
      return message("query_view_failure_too_large");
    case "export-unavailable":
    case "output-error":
    case "invalid-argument":
    case "query-id-in-use":
    case "query-failed":
      return message("query_view_failure_internal");
    case "query-memory-limit":
      return message("query_fault_memory");
    case "query-time-limit":
      return message("query_fault_time");
    case "duplicate-library":
    case "invalid-group":
    case "invalid-path":
    case "unknown-field":
    case "unknown-path":
    case "unsortable-field":
    case "invalid-limit":
    case "invalid-search":
    case "relevance-without-search":
    case "matches-without-search":
    case "match-without-search":
    case "invalid-filter":
    case "unfilterable-field":
    case "unknown-function":
    case "unknown-property":
    case "wrong-argument-count":
    case "wrong-argument-type":
    case "wrong-operand-type":
    case "invalid-context":
    case "unbound-context":
    case "invalid-formula-name":
    case "invalid-formula-result":
    case "unknown-formula":
    case "formula-cycle":
    case "reads-faulted-formula":
    case "unsupported-regexp":
    case "vault-filter-nested":
    case "vault-filter-mixed":
      return { kind: "query-text" };
    default:
      return code satisfies never;
  }
}

const WHOLE_SHELL_ARGUMENT = regex("^[a-z][\\w-]*='((?:[^']|'\"'\"')*)'$");

function shellValue(raw: string): string {
  const value = raw.replaceAll(`'"'"'`, "'");
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return value;
    return parsed
      .map((entry: unknown) =>
        typeof entry === "string"
          ? entry
          : typeof entry === "object" &&
              entry !== null &&
              "field" in entry &&
              typeof entry.field === "string"
            ? entry.field
            : JSON.stringify(entry),
      )
      .join(", ");
  } catch {
    return value;
  }
}

function correctionForm(text: string): string {
  const shell = WHOLE_SHELL_ARGUMENT.exec(text);
  return shell ? shellValue(shell[1]) : text;
}

/** The text of a fault that a Query View says in its own words. */
function viewText({ fault }: ReportedFault): string | undefined {
  if (fault.kind === "unknown" && fault.role === "formula" && fault.name !== "")
    return m.query_view_failure_formula_undefined({
      name: fault.name,
      add: m.query_view_formula_add(),
    });
  if (fault.kind !== "plain" || fault.reason[0] !== "search") return undefined;
  const [, text, problem] = fault.reason;
  return searchFaultText(faultLine({ text, problem }));
}

export function readerSource(
  diagnostic: ViewDiagnostic,
  library: LibraryRead,
): ReaderDiagnosticSource | string {
  const failure = readerFailure(diagnostic.code, library);
  if (failure.kind === "message") return FAILURE_MESSAGES[failure.key]();
  const { [REPORTED_FAULT]: reported, ...facts } = diagnostic;
  const text = reported && viewText(reported);
  return {
    ...facts,
    ...(text === undefined
      ? reported && { [REPORTED_FAULT]: reported }
      : { message: text, hint: "" }),
    suggestions: [
      ...new Set((diagnostic.suggestions ?? []).map(correctionForm)),
    ],
  };
}

export function sourceText(source: ReaderDiagnosticSource | string): string {
  return typeof source === "string" ? source : readerText(source);
}

export function readerFailureText(
  diagnostic: ViewDiagnostic,
  library: LibraryRead,
): string {
  return sourceText(readerSource(diagnostic, library));
}

export function readerWarningText({
  code,
  found,
  location,
  [COMPARISON]: comparison,
  message,
}: Diagnostic<QueryViewResult["warnings"][number]["code"]>): string {
  switch (code) {
    case "key-outside-target-libraries":
      return m.query_view_warning_outside_library_scope();
    case "unknown-collection":
      return m.query_view_warning_unknown_collection({ path: found });
    case "unused-formula":
      return m.query_fault_unused_formula({ name: found });
    case "never-true":
    case "always-true": {
      const text = comparison ? comparisonText(comparison) : message;
      return location?.argument === "formulas" && location.path !== undefined
        ? m.query_fault_in_formula({ name: location.path, text })
        : text;
    }
    default:
      return code satisfies never;
  }
}
