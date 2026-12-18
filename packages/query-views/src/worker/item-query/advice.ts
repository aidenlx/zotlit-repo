import { checkQuery } from "@zotlit/item-query";
import type { Diagnostic, ItemQueryRequest } from "@zotlit/item-query";
import type { DecodedQuery } from "@zotlit/zotero-reads/contract/query-codec.ts";

import { CLI_DATASETS } from "./datasets.ts";

export const HOST = {
  index: {
    fileExport: true,
    cancellation: true,
    largeResult:
      "Run the query with output=<absolute-path> to write the complete response to a new JSON file, or reduce the fields or limit.",
  },
  none: {
    fileExport: false,
    cancellation: false,
    largeResult:
      "Request fewer fields, add a filter or reduce the limit, then run the query again.",
  },
} as const;

export type WordSearch = keyof typeof HOST;
export type Request = Omit<ItemQueryRequest, "libraries">;

export interface Correction {
  readonly request: Request;
  readonly suggestion: string;
  readonly hint?: string;
}

export function checkedAdvice<D extends Diagnostic>(
  mode: WordSearch,
  diagnostic: D,
  {
    fallback,
    query,
    candidates = [],
    customFields,
  }: {
    fallback: string;
    query?: DecodedQuery;
    candidates?: readonly Correction[];
    customFields?: readonly string[] | undefined;
  },
): D {
  const host = HOST[mode];
  const valid = candidates.filter(({ request }) => {
    if (!query) return false;
    if (
      !host.fileExport &&
      (query.format !== "json" ||
        "output" in query ||
        request.limit === null ||
        request.group !== undefined)
    )
      return false;
    return !checkQuery(
      CLI_DATASETS[query.from].dataset,
      { ...request, customFields },
      mode === "index",
    );
  });
  const first = valid[0];
  const hint = first ? (first.hint ?? `Try: ${first.suggestion}`) : fallback;
  return {
    ...diagnostic,
    hint,
    suggestions: valid.map(({ suggestion }) => suggestion),
    report: [...diagnostic.report.slice(0, -1), hint],
  };
}
