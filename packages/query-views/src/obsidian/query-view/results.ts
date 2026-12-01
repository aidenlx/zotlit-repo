import type { ConditionIssue } from "#core/query-view/query-file.ts";
import type {
  LibraryRead,
  ViewDiagnostic,
  ViewWarning,
} from "#obsidian/query-view/reader-failure.ts";
import type {
  QueryViewOutcome,
  QueryViewRequest,
  QueryViewRow,
} from "#worker/item-query/query-view.ts";

import { nameDictionary } from "@zotlit/item-query";
import type { NameDictionary } from "@zotlit/item-query";
import type { ReaderDiagnosticSource } from "@zotlit/obsidian-kit/reader-diagnostic.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { PlacedFault } from "@zotlit/template-workbench/core/language/index.ts";

import type { ShownRecord } from "./record-rows.tsx";
import type { LayoutGroup } from "./rows.ts";

import {
  readerSource,
  sourceText,
} from "#obsidian/query-view/reader-failure.ts";

export type QueryViewWarning = ViewWarning;

export interface ResultSnapshot {
  rows: readonly QueryViewRow[];
  count: number;
  records: readonly ShownRecord[];
  matched: number;
  groups: readonly LayoutGroup[];
  truncated: boolean;
  ranked: boolean;
  warnings: readonly QueryViewWarning[];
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
  formulaIssues: nameDictionary(),
};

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
  return nameDictionary(
    faults.map(([name, diagnostic]): [string, FormulaIssue] => {
      const message = sourceText(readerSource(diagnostic, library));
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
