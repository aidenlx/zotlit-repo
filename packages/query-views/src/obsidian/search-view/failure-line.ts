import type { LibraryRead } from "#obsidian/query-view/reader-failure.ts";
import type { Diagnostic } from "#worker/item-query/contract.ts";

import * as m from "@zotlit/plugin-messages/messages.ts";

import { readerFailure } from "#obsidian/query-view/reader-failure.ts";

const LIBRARY_SOURCE_ROW = "settings_library_source";
const LIBRARY_SCOPE_ROW = "settings_library_scope";

interface FailureLine {
  readonly text: string;
  /** The settings row that can fix the failure. */
  readonly row: string | null;
}

const line = (text: string, row: string | null = null): FailureLine => ({
  text,
  row,
});

/** The line of a search whose read failed for a cause outside its text, in the language of the UI. */
export function failureLine(
  code: Diagnostic["code"],
  library: LibraryRead,
): FailureLine {
  const failure = readerFailure(code, library);
  if (failure.kind === "query-text") return line(m.search_view_failed());
  switch (failure.key) {
    case "query_view_failure_database_missing":
    case "query_view_failure_library_unavailable":
    case "query_view_failure_read_error":
      return line(m.search_view_source_unreadable(), LIBRARY_SOURCE_ROW);
    case "query_view_failure_library_loading":
      return line(m.query_view_failure_library_loading());
    case "query_view_failure_layout":
      return line(m.query_view_failure_layout());
    case "query_view_failure_no_library":
    case "query_view_failure_library_not_found":
      return line(m.query_view_failure_no_library(), LIBRARY_SCOPE_ROW);
    case "online_library_read_queue_full":
      return line(m.online_library_read_queue_full());
    case "online_library_read_large_request":
      return line(m.online_library_read_large_request());
    case "online_library_read_large_record":
    case "query_view_failure_too_large":
    case "query_view_failure_internal":
      return line(m.search_view_failed());
  }
}
