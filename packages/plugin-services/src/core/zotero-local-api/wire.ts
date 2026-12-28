import { Duration, Redacted, Schema, SchemaIssue } from "effect";
import type { HttpClientError } from "effect/http";

import type {
  AnnotationPosition,
  AnnotationPositionRaw,
  ResolvedAnnotationTypeName,
} from "@zotlit/db";
import { parseAnnotationPosition } from "@zotlit/db/domain";
import {
  isTransportAbort,
  parseJson,
} from "@zotlit/plugin-kernel/zotero-http.ts";
import type { RetryDelay } from "@zotlit/shared/retry-delay";
import { retryDelayMs } from "@zotlit/shared/retry-delay";
import { AnnotationDraft } from "@zotlit/zotero-api";
import type {
  AnnotationChange,
  Item,
  ItemPatch,
  WriteResult,
} from "@zotlit/zotero-api";
import { formatIndexedKey, isItemKey } from "@zotlit/zotero-types/keys";

export const API_VERSION = "3";

export const CLIENT_NAME = "ZotLit for Obsidian";

const SERVER_ID_RE = /^[0-9A-Za-z]{12}$/;

const API_KEY_RE = /^[0-9A-Za-z]{32}$/;

const COLOR_RE = /^#[0-9a-f]{6}$/;

const SORT_INDEX_RE = /^(?:\d{5}\|\d{6}\|\d{5}|\d{5}\|\d{8}|\d{7,8})$/;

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

export type LocalItemPatch = typeof ItemPatch.Type;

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
        | AnnotationChange
      )[];
    }
  | {
      readonly endpoint: "updateItem";
      readonly params: ItemParams;
      readonly payload: LocalItemPatch;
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

export interface LocalApiAnnotation {
  key: string;
  type: ResolvedAnnotationTypeName;
  color: string | null;
  comment: string | null;
  text: string | null;
  position: AnnotationPosition;
  version: number;
  sortIndex: string;
  parentKey: string;
  pageLabel: string | null;
  dateAdded: string | null;
  dateModified?: string | null;
  authorName?: string | null;
  isExternal?: boolean | null;
  tags: string[];
  tagDetails?: { name: string; type: number }[];
}

export interface LocalAnnotations {
  readonly libraryVersion: number;
  readonly annotations: readonly LocalApiAnnotation[];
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
      return body === "itemType property not provided"
        ? { kind: "not-found" }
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
      return { kind: "not-found" };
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

export function readAnnotationPage(
  items: readonly LocalItem[],
  attachmentKey: string,
): LocalApiResult<LocalApiAnnotation[]> {
  const annotations: LocalApiAnnotation[] = [];
  for (const item of items) {
    const record = readAnnotationItem(item, attachmentKey);
    if ("failure" in record) return record;
    annotations.push(record.value);
  }
  return { value: annotations };
}

export function readCreateResult(
  { created }: LocalWritten,
  expected: {
    parentKey: string;
    type: ResolvedAnnotationTypeName;
    standing?: LocalApiAnnotation;
  },
): LocalApiResult<LocalApiAnnotation> {
  if (created === null)
    return { failure: invalid("create answered no object") };
  const { successful, success, unchanged, failed } = created;
  const [refused] = Object.values(failed);
  if (refused) {
    return {
      failure:
        refused.code === 412
          ? { kind: "conflict" }
          : invalid(`create refused: ${refused.code} ${refused.message}`),
    };
  }
  if (expected.standing && unchanged["0"] !== undefined)
    return { value: expected.standing };

  const key = success["0"];
  const item = successful["0"];
  if (key === undefined || item === undefined) {
    return { failure: invalid("create answered no object") };
  }
  if (!isItemKey(key) || item.key !== key || item.data.key !== key) {
    return { failure: invalid(`create answered key ${item.key}`) };
  }
  const annotation = readAnnotationItem(item, expected.parentKey);
  if ("failure" in annotation) return annotation;
  if (annotation.value.type !== expected.type) {
    return {
      failure: invalid(`create answered ${annotation.value.type}`),
    };
  }
  return annotation;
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

const isAnnotationType = Schema.is(AnnotationDraft.fields.annotationType);

export function readAnnotationItem(
  item: LocalItem,
  attachmentKey: string,
): LocalApiResult<LocalApiAnnotation> {
  const { data } = item;
  if (!isItemKey(item.key) || item.key !== data.key) {
    return { failure: invalid(`annotation key ${item.key}`) };
  }
  const {
    parentItem,
    annotationType: type,
    annotationSortIndex: sortIndex,
    annotationPosition: rawPosition,
  } = data;
  if (
    data.itemType !== "annotation" ||
    typeof parentItem !== "string" ||
    type === undefined ||
    sortIndex === undefined ||
    rawPosition === undefined
  ) {
    return { failure: invalid(`${item.key} is not an annotation`) };
  }
  if (!isAnnotationType(type)) {
    return { failure: invalid(`${item.key} annotation type ${type}`) };
  }

  const groupID = item.library.type === "group" ? item.library.id : null;
  const parent = formatIndexedKey(parentItem, groupID);
  if (parent !== attachmentKey) {
    return { failure: invalid(`${item.key} belongs to ${parent}`) };
  }

  const color = emptyToNull(data.annotationColor);
  if (color !== null && !COLOR_RE.test(color)) {
    return { failure: invalid(`${item.key} colour ${color}`) };
  }

  if (!SORT_INDEX_RE.test(sortIndex)) {
    return { failure: invalid(`${item.key} sort index ${sortIndex}`) };
  }

  const position = narrowPosition(rawPosition);
  if (position.kind === "unknown") {
    return { failure: invalid(`${item.key} position`) };
  }
  if (!pairsWithType(type, position)) {
    return { failure: invalid(`${item.key} is ${type}, ${position.kind}`) };
  }

  const tags = data.tags ?? [];
  return {
    value: {
      key: formatIndexedKey(item.key, groupID),
      type,
      color,
      comment: emptyToNull(data.annotationComment),
      text: emptyToNull(data.annotationText),
      position,
      version: item.version,
      sortIndex,
      parentKey: parent,
      pageLabel: emptyToNull(data.annotationPageLabel),
      dateAdded: emptyToNull(data.dateAdded),
      dateModified: emptyToNull(data.dateModified),
      authorName: emptyToNull(data.annotationAuthorName),
      isExternal: null,
      tags: tags.map((entry) => entry.tag),
      tagDetails: tags.map((entry) => ({
        name: entry.tag,
        type: entry.type ?? 0,
      })),
    },
  };
}

function narrowPosition(raw: string): AnnotationPosition {
  const value = parseJson(raw);
  if (typeof value !== "object" || value === null)
    return { kind: "unknown", raw };
  for (const contentType of [
    "application/pdf",
    "application/epub+zip",
    "text/html",
  ]) {
    const position = parseAnnotationPosition(
      value as AnnotationPositionRaw,
      contentType,
    );
    if (position.kind !== "unknown") return position;
  }
  return { kind: "unknown", raw };
}

function pairsWithType(
  type: ResolvedAnnotationTypeName,
  position: AnnotationPosition,
): boolean {
  switch (position.kind) {
    case "pdf-ink":
      return type === "ink";
    case "pdf-text":
      return type === "text";
    case "pdf-rects":
      return type !== "ink" && type !== "text";
    default:
      return true;
  }
}

function emptyToNull(value: string | undefined): string | null {
  return value === undefined || value === "" ? null : value;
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
