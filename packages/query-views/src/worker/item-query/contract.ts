import type { ItemQueryLayoutError } from "@zotlit/db/item-query";
import { renderDiagnostic } from "@zotlit/item-query";
import type {
  DecodeFault,
  Diagnostic as QueryDiagnostic,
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
  createRenderedCliDiagnostics,
} from "@zotlit/obsidian-kit/worker/cli-diagnostic.ts";
import type { SchemaAsset } from "@zotlit/template-workbench/worker/cli/schema-asset.ts";
import type { WorkbenchIdentity } from "@zotlit/template-workbench/worker/cli/workbench-identity.ts";
import type { LibrarySelector } from "@zotlit/zotero-reads/contract/library-scope.ts";
import { QUERY_EXPORT_FORMATS } from "@zotlit/zotero-reads/contract/query-codec.ts";
import type { SourceIdentity } from "@zotlit/zotero-reads/contract/source-identity.ts";

import { noCorrection, HOST } from "./advice.ts";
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
export const INLINE_MAX_BYTES = 1024 * 1024;
export const QUERY_ID_FORM = `1 to ${QUERY_ID_MAX_LENGTH} ASCII letters, digits, ., _, or -`;

export function queryCancelledText(id: string): string {
  return `The query '${id}' was cancelled by ${QUERY_CANCEL_COMMAND}.`;
}

export const DIAGNOSTIC_HINTS = {
  "online-read-busy":
    "Wait for the current online library read to finish, then retry.",
  "online-record-too-large":
    "Exclude this record from the online library request.",
  "online-result-too-large":
    "Narrow the query with a filter or a limit, or request fewer fields.",
  "result-too-large": HOST.index.largeResult,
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
} as const satisfies Record<string, string>;

export const RESULT_TOO_LARGE_HINTS = {
  [QUERY_VALUES_COMMAND]:
    "Narrow match or reduce limit in zotlit:query-values, then run it again.",
  [QUERY_SCHEMA_COMMAND]:
    "Run zotlit:query-schema with from=<items|attachments|annotations> to describe one Query Dataset.",
} as const satisfies Partial<Record<QueryCliCommand, string>>;

interface FailureFacts {
  readonly parameter?:
    | "fields"
    | "sort"
    | "limit"
    | "library"
    | "id"
    | undefined;
  readonly library?: LibrarySelector;
  readonly missing?: ItemQueryLayoutError["missing"];
  readonly id?: string;
}

export const DESCRIPTIONS = {
  "online-read-busy": "The online library read queue is full.",
  "online-request-too-large":
    "The online library request exceeds the input size limit.",
  "online-record-too-large": ({ parameter }) => {
    if (parameter === "fields")
      return "One row of the result exceeds the available memory.";
    if (parameter === "sort")
      return "One sort record exceeds the available memory.";
    return "A record exceeds the online library size limit.";
  },
  "online-result-too-large":
    "The complete result exceeds the available memory.",
  "result-too-large": `The JSON response exceeds the inline limit of ${INLINE_MAX_BYTES} bytes.`,
  "export-unavailable": "This device cannot write an export file.",
  "output-error": "ZotLit could not write the export file.",
  "invalid-argument": "The command has an invalid argument.",
  "query-id-in-use": ({ id }) =>
    id
      ? `A query with the id '${id}' is running in this vault.`
      : "A query with this id is running in this vault.",
  "source-unavailable": "The connected Zotero source is unavailable.",
  "library-not-found": ({ library }) =>
    library?.type === "group"
      ? `The connected Zotero source holds no group Library with the group ID ${library.groupID}.`
      : "The connected Zotero source holds no personal Library.",
  "no-library-available":
    "The connected Zotero source holds no Library of the Library Scope.",
  "database-error": "ZotLit Query could not read the Zotero database.",
  "unsupported-database-layout": ({ missing }) => {
    const summary =
      "This version of ZotLit cannot read the layout of this Zotero database.";
    if (missing === undefined || missing.length === 0) return summary;
    const gaps = missing.map(({ table, column }) =>
      column === null ? `the table ${table}` : `${table}.${column}`,
    );
    return `${summary} Missing: ${gaps.join(", ")}.`;
  },
} satisfies Record<
  keyof typeof DIAGNOSTIC_HINTS | "online-request-too-large",
  string | ((facts: FailureFacts) => string)
>;

export type AdapterDiagnosticCode = keyof typeof DESCRIPTIONS;

export interface Diagnostic extends QueryDiagnostic<
  AdapterDiagnosticCode | ItemQueryError["code"]
> {
  details?: { parameter: string };
}

const base = createRenderedCliDiagnostics<
  typeof DIAGNOSTIC_HINTS,
  Diagnostic["details"]
>(DIAGNOSTIC_HINTS, "invalid-argument");

export function diagnostic(
  code: AdapterDiagnosticCode,
  facts: FailureFacts = {},
): Diagnostic {
  const description = DESCRIPTIONS[code];
  const message =
    typeof description === "string" ? description : description(facts);
  const parameter = code === "export-unavailable" ? "output" : facts.parameter;
  return {
    ...noCorrection(renderDiagnostic({ code, message, hint: "" })),
    ...(parameter && { details: { parameter } }),
  };
}

export function rejectionDiagnostic(rejection: DecodeFault): Diagnostic {
  const { parameter } = rejection;
  const result = base.rejectionDiagnostic(
    parameter.startsWith("--") || parameter === "vault"
      ? {
          ...rejection,
          message: `Parameter '${parameter}' is not valid after the command name.`,
        }
      : rejection,
  );
  return noCorrection({ ...result, report: [result.message, ""] });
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
  | { ok: false; diagnostic: Diagnostic }
  | {
      ok: true;
      identity: QueryIdentity;
      libraries: readonly LibraryWire[];
      request: object;
      returnedCount: number;
      totalCount?: number;
      groups?: readonly QueryGroup[];
      truncated: boolean;
      warnings: readonly QueryDiagnostic<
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

export function fileReceipt(
  command: QueryCliCommand,
  summary: { readonly ok: true } & Readonly<Record<string, unknown>>,
  file: { path: string; bytes: number; format: QueryOutputFormat },
): string {
  return serialize(command, { ...summary, file });
}

function serialize(command: QueryCliCommand, tail: object): string {
  return JSON.stringify(
    { contractVersion: CONTRACT_VERSION, command, ...tail },
    null,
    2,
  );
}

export function failure(
  command: QueryCliCommand,
  diagnostic: Diagnostic,
): string {
  return envelope(command, { ok: false, diagnostic });
}

export function queryIdInUseFailure(
  id: string,
  command: QueryCliCommand,
): string {
  return failure(
    command,
    diagnostic("query-id-in-use", { id, parameter: "id" }),
  );
}
