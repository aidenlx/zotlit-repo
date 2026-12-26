import { Effect } from "effect";

import { checkQuery } from "@zotlit/item-query";
import type { DecodedQuery } from "@zotlit/zotero-reads/contract/query-codec.ts";

import { CLI_DATASETS } from "./datasets.ts";
import type { Reply } from "./render.ts";
import { line, noCorrectionHint, reportLines } from "./render.ts";

export const HOST = {
  plugin: {
    fileExport: true,
    plugin: true,
    context: true,
    annotationImages: true,
    cancellation: true,
    largeResult:
      "Run the query with output=<absolute-path> to write the complete response to a new JSON file, or reduce the fields or limit.",
  },
  cloud: {
    fileExport: false,
    plugin: false,
    context: false,
    annotationImages: false,
    cancellation: false,
    largeResult:
      "Request fewer fields, add a filter or reduce the limit, then run the query again.",
  },
} as const;

export type HostName = keyof typeof HOST;

export type Host = (typeof HOST)[HostName];

export function supportsArgument(mode: HostName, key: string) {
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
}
export type Replay<R> = (
  query: DecodedQuery,
) => Effect.Effect<boolean, never, R>;

export interface Advice<D extends Reply> {
  readonly diagnostic: Omit<Reply<D["code"]>, "hint" | "suggestions">;
  readonly hint: readonly Correction[] | null;
}

export function advice<D extends Reply>(
  diagnostic: D,
  corrections: readonly Correction[] = [],
): Advice<D> {
  const { hint: _hint, suggestions: _suggestions, ...facts } = diagnostic;
  return {
    diagnostic: facts,
    hint: corrections.length > 0 ? corrections : null,
  };
}

export function noCorrection<Code extends string>(
  diagnostic: Omit<Reply<Code>, "hint" | "suggestions">,
): Reply<Code> {
  const { code } = diagnostic.message;
  const hint =
    code === "reading-off"
      ? line("turn-on-reading")
      : code === "text-sync-off"
        ? line("turn-on-text-sync")
        : noCorrectionHint(diagnostic);
  return {
    ...diagnostic,
    hint,
    suggestions: [],
    report: reportLines(
      diagnostic.message,
      hint,
      diagnostic.report.slice(1, -1),
    ),
  };
}

export function checkedAdvice<D extends Reply, R>(
  mode: HostName,
  { diagnostic, hint: candidates }: Advice<D>,
  replay: Replay<R>,
): Effect.Effect<Reply<D["code"]>, never, R> {
  return Effect.gen(function* () {
    const valid: Correction[] = [];
    for (const correction of candidates ?? []) {
      const { request } = correction;
      if (
        request.format !== "json" ||
        request.output !== undefined ||
        (!HOST[mode].context && request.context !== undefined) ||
        (!HOST[mode].cancellation && request.id !== undefined) ||
        checkQuery(CLI_DATASETS[request.from].dataset, {
          ...request,
          customFields: correction.customFields,
        })
      )
        continue;
      if (yield* replay(request)) {
        valid.push({ request, changes: correction.changes });
      }
    }
    const first = valid[0];
    if (!first) return noCorrection<D["code"]>(diagnostic);

    const hint = line("correction", first, diagnostic.code);
    return {
      ...diagnostic,
      hint,
      suggestions: [],
      corrections: valid,
      report: reportLines(
        diagnostic.message,
        hint,
        diagnostic.report.slice(1, -1),
      ),
    } satisfies Reply<D["code"]>;
  });
}
