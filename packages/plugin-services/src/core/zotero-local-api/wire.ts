import { Duration, Redacted, Schema, SchemaIssue } from "effect";
import type { HttpClientError } from "effect/http";

import { isTransportAbort } from "@zotlit/plugin-kernel/zotero-http.ts";
import type { RetryDelay } from "@zotlit/shared/retry-delay";
import { retryDelayMs } from "@zotlit/shared/retry-delay";
import type {
  AnnotationDraft,
  Item,
  ItemChange,
  PaperDraft,
  Setting,
  WriteResult,
} from "@zotlit/zotero-api";

export const API_VERSION = "3";

export const CLIENT_NAME = "ZotLit for Obsidian";

const SERVER_ID_RE = /^[0-9A-Za-z]{12}$/;

const API_KEY_RE = /^[0-9A-Za-z]{32}$/;

export type LocalApiFailure =
  | { kind: "unreachable" }
  | { kind: "local-api-disabled" }
  | { kind: "unauthorized" }
  | { kind: "denied" }
  | { kind: "not-remembered" }
  | { kind: "not-confirmed" }
  | { kind: "not-saved" }
  | { kind: "library-read-only" }
  | { kind: "conflict" }
  | { kind: "not-found" }
  | { kind: "server-changed" }
  | { kind: "cooldown"; retryAfter: Duration.Duration }
  | { kind: "incompatible-zotero" }
  | { kind: "invalid-response"; issue: string }
  | { kind: "unknown-outcome" };

export type LocalApiResult<T> = { value: T } | { failure: LocalApiFailure };

const AUTHORIZE_RATE_LIMIT = retryDelayMs(60_000);

const cooldown = (delay: RetryDelay): LocalApiFailure => ({
  kind: "cooldown",
  retryAfter: Duration.millis(delay),
});

export type LocalItem = Item;

export type LocalWriteResult = typeof WriteResult.Type;

export interface LibraryParams {
  readonly libraryType: "users" | "groups";
  readonly libraryID: number;
}

export interface ItemParams extends LibraryParams {
  readonly itemKey: string;
}

export type LocalWrite =
  | {
      readonly endpoint: "createItems";
      readonly params: LibraryParams;
      readonly payload: readonly (
        | typeof AnnotationDraft.Type
        | PaperDraft
        | ItemChange
      )[];
    }
  | {
      readonly endpoint: "writeSetting";
      readonly params: LibraryParams;
      readonly payload: Readonly<Record<string, Setting>>;
    }
  | {
      readonly endpoint: "deleteItem";
      readonly params: ItemParams;
      readonly version: number;
    };

export interface LocalWritten {
  readonly version: number;
  readonly created: LocalWriteResult | null;
}

export interface ServerHeaders {
  readonly "zotero-server-id"?: string;
  readonly "zotero-api-version"?: string;
}

export type LocalApiError =
  | HttpClientError.HttpClientError
  | Schema.SchemaError
  | { readonly _tag: "Denied" }
  | {
      readonly _tag:
        | "BadRequest"
        | "Unauthorized"
        | "Forbidden"
        | "NotFound"
        | "PreconditionFailed"
        | "PreconditionRequired"
        | "NotImplemented";
      readonly text: string;
    }
  | {
      readonly body: {
        readonly _tag: "TooManyRequests";
        readonly text: string;
      };
      readonly headers: { readonly retryAfterMs: RetryDelay | undefined };
    };

export interface LocalAnnotations {
  readonly libraryVersion: number;
  readonly items: ReadonlyMap<string, LocalItem>;
}

export interface WireTag {
  tag: string;
  type?: number;
}

export function serverFailure(
  headers: ServerHeaders,
  serverID: string | null,
): LocalApiFailure | null {
  const answered = headers["zotero-server-id"];
  if (serverID !== null && answered !== undefined && answered !== serverID) {
    return { kind: "server-changed" };
  }
  const version = headers["zotero-api-version"];
  if (version !== undefined && version !== API_VERSION) {
    return { kind: "incompatible-zotero" };
  }
  return serverID !== null && answered !== serverID
    ? invalid(`server id ${answered ?? "absent"}`)
    : null;
}

export function failureOf(
  error: Exclude<LocalApiError, HttpClientError.HttpClientError>,
  label: string,
): LocalApiFailure {
  if (Schema.isSchemaError(error)) {
    return invalid(`${label}: ${issueOf(error)}`);
  }
  if ("body" in error) {
    return cooldown(error.headers.retryAfterMs ?? AUTHORIZE_RATE_LIMIT);
  }
  if (error._tag === "Denied") return { kind: "denied" };
  const body = error.text.trim();
  switch (error._tag) {
    case "BadRequest":
      return body.includes("Endpoint does not support method")
        ? { kind: "incompatible-zotero" }
        : invalid(`400 ${body}`);
    case "Unauthorized":
      return { kind: "unauthorized" };
    case "Forbidden":
      if (body.includes("Local API is not enabled")) {
        return { kind: "local-api-disabled" };
      }
      return body.includes("Write access denied")
        ? { kind: "library-read-only" }
        : invalid(`403 ${body}`);
    case "NotFound":
      return body === "No endpoint found"
        ? { kind: "incompatible-zotero" }
        : { kind: "not-found" };
    case "PreconditionFailed":
      return body.includes("Zotero-Server-ID does not match")
        ? { kind: "server-changed" }
        : { kind: "conflict" };
    case "NotImplemented":
      return { kind: "incompatible-zotero" };
    default:
      return invalid(`${error._tag} ${body}`);
  }
}

export function transportFailure(
  error: HttpClientError.HttpClientError,
  label: string,
): LocalApiFailure | null {
  if (isTransportAbort(error)) return { kind: "unknown-outcome" };
  switch (error.reason._tag) {
    case "StatusCodeError":
    case "DecodeError":
    case "EmptyBodyError":
      return invalid(`${label}: ${error.reason.response.status}`);
    default:
      return null;
  }
}

/** Zotero may have done what a request asks for when the connection breaks before the answer. A refused connection gives Zotero no request. */
export function connectionBroke({
  reason,
}: HttpClientError.HttpClientError): boolean {
  return (
    reason._tag === "TransportError" &&
    (reason.cause as NodeJS.ErrnoException | undefined)?.code !== "ECONNREFUSED"
  );
}

export function libraryParams({
  groupID,
}: {
  groupID: number | null;
}): LibraryParams {
  return groupID === null
    ? { libraryType: "users", libraryID: 0 }
    : { libraryType: "groups", libraryID: groupID };
}

export function libraryPath(library: { groupID: number | null }): string {
  const { libraryType, libraryID } = libraryParams(library);
  return `${libraryType}/${libraryID}`;
}

export interface AuthorizationGrant {
  apiKey: Redacted.Redacted<string>;
  remember: boolean;
}

export function readGrant({
  key,
  remember,
}: {
  readonly key: string;
  readonly remember: boolean;
}): LocalApiResult<AuthorizationGrant> {
  if (!API_KEY_RE.test(key)) {
    return {
      failure: invalid(`authorization key of ${key.length} characters`),
    };
  }
  return { value: { apiKey: Redacted.make(key), remember } };
}

export function isServerID(value: string): boolean {
  return SERVER_ID_RE.test(value);
}

export function invalid(issue: string): LocalApiFailure {
  return { kind: "invalid-response", issue };
}

const formatIssue = SchemaIssue.makeFormatterStandardSchemaV1();

function issueOf(error: Schema.SchemaError): string {
  const [first] = formatIssue(error.issue).issues;
  if (!first) return "unreadable";
  const path = (first.path ?? []).map((segment) =>
    String(typeof segment === "object" ? segment.key : segment),
  );
  return `${path.length > 0 ? path.join(".") : "body"}: ${first.message}`;
}
