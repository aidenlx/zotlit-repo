import type { QueryViewState } from "#obsidian/query-view/view.tsx";

import * as m from "@zotlit/plugin-messages/messages.ts";
import { unreadableLibraryText } from "@zotlit/plugin-services/obsidian/managed-binary/pack-row.ts";
import type { DatabaseProblem } from "@zotlit/plugin-services/obsidian/protocol/outcome.ts";

import { sourceText } from "#obsidian/query-view/reader-failure.ts";

export interface AnnotationQueryState {
  readonly queryProblem: {
    readonly message: string;
    readonly detail: string;
  } | null;
  readonly filterError: boolean;
}

export function annotationQueryState(
  unreadable: DatabaseProblem | null,
  state: Pick<QueryViewState, "phase" | "failure" | "results">,
): AnnotationQueryState {
  const failure = state.phase === "failed" ? state.failure : null;
  const failed = failure !== null;
  const keptResults = state.results !== null;
  return {
    queryProblem: unreadable
      ? {
          message: unreadableLibraryText(
            unreadable.pack,
            m.annot_view_zotero_unreadable(),
          ),
          detail: "",
        }
      : failed && !keptResults
        ? {
            message: m.annot_view_query_failed(),
            detail: sourceText(failure.reader),
          }
        : null,
    filterError:
      !unreadable && failed && keptResults && failure.filterIssue !== null,
  };
}
