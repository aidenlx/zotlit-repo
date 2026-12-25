import { Schema } from "effect";

import type {
  DecodeFault,
  ItemQueryError,
  QuerySearch,
  QuerySummary,
  QueryGroup,
  SchemaCustomField,
  SortSpec,
} from "@zotlit/item-query";
import {
  INVALID_ARGUMENT_HINT,
  SOURCE_UNAVAILABLE_HINT,
} from "@zotlit/obsidian-kit/worker/cli-diagnostic.ts";
import type { SchemaAsset } from "@zotlit/template-workbench/worker/cli/schema-asset.ts";
import type { WorkbenchIdentity } from "@zotlit/template-workbench/worker/cli/workbench-identity.ts";
import {
  librarySelectorSchema,
  selectorKey,
} from "@zotlit/zotero-reads/contract/library-scope.ts";
import type { LibrarySelector } from "@zotlit/zotero-reads/contract/library-scope.ts";
import { QUERY_EXPORT_FORMATS } from "@zotlit/zotero-reads/contract/query-codec.ts";
import type { SourceIdentity } from "@zotlit/zotero-reads/contract/source-identity.ts";

import type { Reply, AdapterDiagnosticCode, FailureFacts } from "./render.ts";
import {
  describe,
  problem,
  quote,
  line,
  serializeReply,
  LIMIT_HINTS,
} from "./render.ts";
export { DESCRIPTIONS, INLINE_MAX_BYTES } from "./render.ts";
export type { AdapterDiagnosticCode } from "./render.ts";
import { HOST } from "./advice.ts";
import contractVersion from "./contract-version.json" with { type: "json" };
import type { SearchWarningCode } from "./search-warnings.ts";

export const CONTRACT_VERSION = contractVersion.contractVersion;

export const QUERY_COMMAND = "zotlit:query" as const;
export const QUERY_CANCEL_COMMAND = "zotlit:query-cancel" as const;
export const QUERY_VALUES_COMMAND = "zotlit:query-values" as const;
export const QUERY_SCHEMA_COMMAND = "zotlit:query-schema" as const;
export const QUERY_GUIDE_COMMAND = "zotlit:query-guide" as const;

export type QueryCliCommand =
  | typeof QUERY_COMMAND
  | typeof QUERY_VALUES_COMMAND
  | typeof QUERY_CANCEL_COMMAND
  | typeof QUERY_SCHEMA_COMMAND
  | typeof QUERY_GUIDE_COMMAND;

export const DEFAULT_CLI_LIMIT = 100;
export const QUERY_OUTPUT_FORMATS = QUERY_EXPORT_FORMATS;
export type QueryOutputFormat = (typeof QUERY_OUTPUT_FORMATS)[number];
export const QUERY_ID_MAX_LENGTH = 128;
export const LOCAL_QUERY_TIME_LIMIT_MS = 25_000;
export const QUERY_ID_FORM = `1 to ${QUERY_ID_MAX_LENGTH} ASCII letters, digits, ., _, or -`;

export function queryCancelledText(id: string): string {
  return `The query '${id}' was cancelled by ${QUERY_CANCEL_COMMAND}.`;
}

export const DIAGNOSTIC_HINTS = {
  "online-request-too-large": "Shorten the query or request fewer fields.",
  "online-read-busy":
    "Wait for the current online library read to finish, then retry.",
  "online-record-too-large":
    "Exclude this record from the online library request.",
  "online-result-too-large":
    "Narrow the query with a filter or a limit, or request fewer fields.",
  "result-too-large": HOST.plugin.largeResult,
  "query-memory-limit": LIMIT_HINTS.memory,
  "query-time-limit": LIMIT_HINTS.time,
  "export-unavailable":
    "Run the query again without output and format to get the answer inline, and reduce the fields or the limit until the answer fits the inline limit.",
  "output-error":
    "Use an absolute output path in an existing writable directory, with a filename that does not exist.",
  "invalid-argument": INVALID_ARGUMENT_HINT,
  "query-id-in-use": `Give this query another id. A query with this id is still running in this vault; the id is free again when that query finishes or is cancelled with ${QUERY_CANCEL_COMMAND}.`,
  "source-unavailable": SOURCE_UNAVAILABLE_HINT,
  "library-not-found":
    "Use personal, or group:<groupID> with the group ID of a group Library that the connected Zotero source holds; library=all reads every Library of the source.",
  "no-library-available":
    "Name the Libraries with library=<list> or use library=all; to change the default, ask the user to select an available Library in the Library scope setting of ZotLit.",
  "database-error":
    "Run the command again; if it fails again, ask the user to check the plugin log.",
  "unsupported-database-layout":
    "Ask the user to update ZotLit: this ZotLit version cannot read the way their Zotero version stores its data. Running the command again gives the same result until then.",
} as const satisfies Record<AdapterDiagnosticCode, string>;

export const RESULT_TOO_LARGE_HINTS = {
  [QUERY_VALUES_COMMAND]:
    "Narrow match or reduce limit in zotlit:query-values, then run it again.",
  [QUERY_SCHEMA_COMMAND]:
    "Run zotlit:query-schema with from=<items|attachments|annotations> to describe one Query Dataset.",
} as const satisfies Partial<Record<QueryCliCommand, string>>;

export interface Diagnostic extends Reply<
  AdapterDiagnosticCode | ItemQueryError["code"]
> {
  details?: { parameter: string };
}

export function diagnostic(
  code: AdapterDiagnosticCode,
  facts: FailureFacts = {},
): Diagnostic {
  const message = line("adapter", code, facts);
  const parameter = code === "export-unavailable" ? "output" : facts.parameter;
  return {
    ...problem(code, message),
    ...(parameter && { details: { parameter } }),
  };
}

export function firstRepeat(
  selectors: readonly LibrarySelector[],
): string | undefined {
  const seen = new Set<string>();
  for (const selector of selectors) {
    const key = selectorKey(selector);
    if (seen.has(key)) return key;
    seen.add(key);
  }
  return undefined;
}

const selectors = Schema.is(Schema.Array(librarySelectorSchema));

export function rejectionDiagnostic({
  parameter,
  issue,
  received,
}: DecodeFault): Diagnostic {
  const index = issue?.keys?.[0];
  const raw = received?.find(([key]) => key === parameter)?.[1];
  const expected = issue?.allowed ?? [];
  const duplicate =
    parameter === "library" && selectors(issue?.input)
      ? firstRepeat(issue.input)
      : undefined;
  const message = duplicate
    ? line("duplicate-selector", quote(duplicate))
    : line("argument", {
        parameter: quote(parameter),
        path: quote(issue?.path ?? parameter),
        unknown: !issue || issue.expected === "never",
        empty: !!issue?.span,
        ...(raw !== undefined && { value: quote(raw) }),
        allowed: expected.map(quote),
      });
  return {
    details: { parameter },
    ...describe(
      {
        code: "invalid-argument",
        severity: "error",
        suggestions: [],
        location: {
          argument: parameter,
          ...(issue && { path: issue.path }),
          ...(typeof index === "number" && { index }),
          ...(issue?.span && { span: issue.span }),
        },
        found: issue?.received ?? "",
        expected,
      },
      message,
    ),
  };
}

export interface QueryIdentity {
  vault: WorkbenchIdentity["vault"];
  source: SourceIdentity;
}

export type LibraryWire =
  | { type: "personal" }
  | { type: "group"; groupID: number; name: string };

export interface LibraryValues {
  library: string;
  name: string;
  totalCount: number;
  returnedCount: number;
  truncated: boolean;
  values: readonly (string | { name: string; type: string })[];
}

export type EnvelopeTail =
  | {
      ok: true;
      identity: QueryIdentity;
      libraries: readonly LibraryWire[];
      request: object;
      returnedCount: number;
      truncated: boolean;
      values: readonly LibraryValues[];
    }
  | { ok: false; diagnostic: Diagnostic | Reply<"internal-error"> }
  | {
      ok: true;
      identity: QueryIdentity;
      libraries: readonly LibraryWire[];
      request: object;
      returnedCount: number;
      totalCount?: number;
      groups?: readonly QueryGroup[];
      truncated: boolean;
      warnings: readonly Reply<
        QuerySummary["warnings"][number]["code"] | SearchWarningCode
      >[];
      search?: QuerySearch;
      rows?: readonly { indexedKey: string; values: object }[];
      file?: { path: string; bytes: number; format: QueryOutputFormat };
    }
  | {
      ok: true;
      identity: QueryIdentity;
      schema: SchemaAsset;
      customFields: readonly SchemaCustomField[];
      datasets: Partial<
        Record<
          "items" | "annotations",
          { fields: readonly string[]; customPrefix: string }
        >
      >;
      defaults: Partial<
        Record<
          "items" | "annotations",
          {
            fields: readonly string[];
            sort: readonly SortSpec[];
            limit: number;
            library: { source: "library-scope" };
          }
        >
      >;
    }
  | {
      ok: true;
      id: string;
      cancelRequested: boolean;
    };

export function envelope(command: QueryCliCommand, tail: EnvelopeTail): string {
  return serialize(command, tail);
}

export type ReceiptSummary = {
  readonly ok: true;
  readonly warnings?: Extract<EnvelopeTail, { warnings: unknown }>["warnings"];
};

export function fileReceipt(
  command: QueryCliCommand,
  summary: ReceiptSummary,
  file: { path: string; bytes: number; format: QueryOutputFormat },
): string {
  return serialize(command, { ...summary, file });
}

function serialize(
  command: QueryCliCommand,
  tail: EnvelopeTail | ReceiptSummary,
): string {
  const body = !tail.ok
    ? {
        ok: false,
        diagnostic: serializeReply<Diagnostic["code"] | "internal-error">(
          tail.diagnostic,
        ),
      }
    : "warnings" in tail && tail.warnings
      ? { ...tail, warnings: tail.warnings.map(serializeReply) }
      : tail;
  return JSON.stringify(
    { contractVersion: CONTRACT_VERSION, command, ...body },
    null,
    2,
  );
}

export function failure(
  command: QueryCliCommand,
  diagnostic: Diagnostic | Reply<"internal-error">,
): string {
  return envelope(command, { ok: false, diagnostic });
}

export function queryIdInUseFailure(
  id: string,
  command: QueryCliCommand,
): string {
  return failure(
    command,
    diagnostic("query-id-in-use", { id: quote(id), parameter: "id" }),
  );
}
