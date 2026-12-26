import type { LibraryRead } from "#obsidian/query-view/reader-failure.ts";
import type { Diagnostic } from "#worker/item-query/contract.ts";

import * as m from "@zotlit/plugin-messages/messages.ts";
import { unreadableLibraryText } from "@zotlit/plugin-services/obsidian/managed-binary/pack-row.ts";

import { readerFailure } from "#obsidian/query-view/reader-failure.ts";

const LIBRARY_SOURCE_ROW = "settings_library_source";
const LIBRARY_SCOPE_ROW = "settings_library_scope";

interface FailureLine {
  readonly text: string;
  /** The settings row that can fix the failure. */
  readonly row: string | null;
  readonly retry: boolean;
}

const line = (
  text: string,
  {
    row = null,
    retry = false,
  }: Partial<Pick<FailureLine, "row" | "retry">> = {},
): FailureLine => ({ text, row, retry });

const failed = () => line(m.search_view_failed(), { retry: true });

const tooLarge = () => line(m.search_view_failed_too_large());

/** The line of a search whose read failed for a cause outside its text, in the language of the UI. */
export function failureLine(
  code: Diagnostic["code"],
  library: LibraryRead,
): FailureLine {
  if (code === "query-memory-limit" || code === "query-time-limit")
    return tooLarge();
  const failure = readerFailure(code, library);
  if (failure.kind === "query-text") return failed();
  switch (failure.key) {
    case "query_view_failure_database_missing":
    case "query_view_failure_library_unavailable":
      return line(
        unreadableLibraryText(
          library.error?.pack,
          m.search_view_source_unreadable(),
        ),
        { row: LIBRARY_SOURCE_ROW },
      );
    case "query_view_failure_read_error":
      return line(m.search_view_source_unreadable(), {
        row: LIBRARY_SOURCE_ROW,
        retry: true,
      });
    case "query_view_failure_library_loading":
      return line(m.query_view_failure_library_loading());
    case "query_view_failure_layout":
      return line(m.query_view_failure_layout());
    case "query_view_failure_no_library":
    case "query_view_failure_library_not_found":
      return line(m.query_view_failure_no_library(), {
        row: LIBRARY_SCOPE_ROW,
      });
    case "online_library_read_queue_full":
      return line(m.online_library_read_queue_full(), { retry: true });
    case "online_library_read_large_request":
      return line(m.online_library_read_large_request());
    case "online_library_read_large_record":
    case "query_view_failure_too_large":
      return tooLarge();
    case "query_view_failure_internal":
      return failed();
  }
}
