import type { ConditionIssue } from "#core/query-view/query-file.ts";
import type { SearchReading } from "#core/search-input/field.ts";
import type {
  LibraryRead,
  ViewDiagnostic,
  ViewWarning,
} from "#obsidian/query-view/reader-failure.ts";
import type {
  QueryViewOutcome,
  QueryViewRequest,
  QueryViewResult,
  QueryViewRow,
} from "#worker/item-query/query-view.ts";

import type { NameDictionary, SearchIndexState } from "@zotlit/item-query";
import { nameDictionary } from "@zotlit/item-query/name-dictionary";
import type { ReaderDiagnosticSource } from "@zotlit/obsidian-kit/reader-diagnostic.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { PlacedFault } from "@zotlit/template-workbench/core/language/index.ts";

import type { ShownRecord } from "./record-rows.tsx";
import type { LayoutGroup, LayoutRows } from "./rows.ts";

import {
  readerSource,
  sourceText,
} from "#obsidian/query-view/reader-failure.ts";
import { serializeReply } from "#worker/item-query/render.ts";

export type QueryViewWarning = ViewWarning;

export interface ResultSnapshot {
  rows: readonly QueryViewRow[];
  count: number;
  records: readonly ShownRecord[];
  matched: number;
  groups: readonly LayoutGroup[];
  truncated: boolean;
  overflowed?: true;
  ranked: boolean;
  warnings: readonly QueryViewWarning[];
  search: SearchReading | null;
  citations: SearchIndexState | null;
  formulaIssues: NameDictionary<FormulaIssue>;
}

export interface FormulaIssue {
  readonly message: string;
  readonly place?: PlacedFault;
}

export interface QueryViewFailure {
  diagnostic: ViewDiagnostic;
  reader: ReaderDiagnosticSource | string;
  filterIssue: ConditionIssue | null;
  formulaIssues: NameDictionary<FormulaIssue>;
}

export const NO_RESULTS: ResultSnapshot = {
  rows: [],
  count: 0,
  records: [],
  matched: 0,
  groups: [],
  truncated: false,
  ranked: false,
  warnings: [],
  search: null,
  citations: null,
  formulaIssues: nameDictionary(),
};

export function shownRows(
  shown: Pick<LayoutRows, "rows">,
  rows: readonly QueryViewRow[],
): QueryViewRow[] {
  const byKey = new Map(rows.map((row) => [row.indexedKey, row]));
  return [...new Set(shown.rows.map((row) => row.annotationKey))].map((key) =>
    byKey.get(key)!,
  );
}

export function firstRowsText(
  results: Pick<ResultSnapshot, "count" | "overflowed">,
  searching: boolean,
): string | null {
  if (!results.overflowed) return null;
  return searching
    ? m.query_view_first_rows_search({ shown: results.count })
    : m.query_view_first_rows({ shown: results.count });
}

export function readySnapshot(
  result: Pick<
    QueryViewResult,
    | "matchedCount"
    | "truncated"
    | "overflowed"
    | "warnings"
    | "search"
    | "citations"
  >,
  shown: LayoutRows & { dropped: boolean },
  {
    rows,
    ranked,
    formulaIssues,
    searchText = "",
  }: Pick<ResultSnapshot, "rows" | "ranked" | "formulaIssues"> & {
    searchText?: string | undefined;
  },
): ResultSnapshot {
  const byKey = new Map(rows.map((row) => [row.indexedKey, row]));
  return {
    rows: shownRows(shown, rows),
    count: shown.count,
    records: shown.rows.map(({ annotationKey, group }) => ({
      row: byKey.get(annotationKey)!,
      ...(group && { group }),
    })),
    matched: result.matchedCount,
    groups: shown.groups.length > 0 ? shown.groups : NO_RESULTS.groups,
    truncated: result.truncated || shown.dropped,
    ...(result.overflowed && { overflowed: true }),
    ranked,
    warnings:
      result.warnings.length > 0
        ? [
            ...new Map(
              result.warnings
                .map(serializeReply)
                .map(({ code, message, found }) => [
                  code === "key-outside-target-libraries" ? code : message,
                  { code, message, found },
                ]),
            ).values(),
          ]
        : NO_RESULTS.warnings,
    search: result.search ? { text: searchText, search: result.search } : null,
    citations: result.citations ?? null,
    formulaIssues,
  };
}

export function formulaIssuesOf(state: {
  results: ResultSnapshot | null;
  failure: QueryViewFailure | null;
}): NameDictionary<FormulaIssue> {
  return (
    state.results?.formulaIssues ??
    state.failure?.formulaIssues ??
    NO_RESULTS.formulaIssues
  );
}

export function formulaIssuesFrom(
  outcome: QueryViewOutcome,
  formulas: QueryViewRequest["formulas"],
  library: LibraryRead,
): NameDictionary<FormulaIssue> {
  const faults = Object.entries(
    (outcome.kind === "result"
      ? outcome.result.formulaDiagnostics
      : outcome.kind === "failed"
        ? outcome.formulaDiagnostics
        : undefined) ?? {},
  );
  if (faults.length === 0) return NO_RESULTS.formulaIssues;
  return nameDictionary(
    faults.map(([name, diagnostic]): [string, FormulaIssue] => {
      const message = sourceText(
        readerSource(serializeReply(diagnostic), library),
      );
      const { location } = diagnostic;
      const text = formulas?.[name];
      return [
        name,
        location?.argument === "formulas" &&
        location.path === name &&
        location.span &&
        text !== undefined
          ? { message, place: { text, span: location.span } }
          : { message },
      ];
    }),
  );
}

export function failedSnapshot(
  previous: ResultSnapshot | null,
  kept: boolean,
  failure: QueryViewFailure,
): {
  phase: "failed";
  results: ResultSnapshot | null;
  failure: QueryViewFailure;
} {
  return {
    phase: "failed",
    results: kept ? previous : null,
    failure,
  };
}

export type ResultCause = "list-change" | "rerun" | "new-request";

export function resultCause(options: {
  readonly fromList: boolean;
  readonly sameRequest: boolean;
  readonly listChangedWhileRunning: boolean;
}): ResultCause {
  if (
    options.fromList ||
    (options.sameRequest && options.listChangedWhileRunning)
  )
    return "list-change";
  return options.sameRequest ? "rerun" : "new-request";
}

export function resultCountText(
  phase: "waiting" | "idle" | "loading" | "ready" | "failed",
  results: Pick<ResultSnapshot, "count" | "matched" | "truncated"> | null,
): string | null {
  if (phase === "loading") return m.query_view_loading();
  if (results === null) return null;
  return results.truncated
    ? m.query_view_results_limited({
        count: results.matched,
        shown: results.count,
      })
    : m.query_view_results({ count: results.count });
}
