import { Effect, Schema, SchemaGetter } from "effect";

import {
  formatIndexedKey,
  isItemKey,
  parseIndexedKey,
} from "@zotlit/zotero-types/keys";

import type { ProtocolAction } from "./actions.ts";
import {
  batchProtocolActionId,
  exploreProtocolActionId,
  importAllNotesProtocolActionId,
  importManyProtocolActionId,
  importProtocolActionId,
  openAttachmentProtocolActionId,
  openInReaderProtocolActionId,
  protocolActionId,
  showInLibraryProtocolActionId,
  updateAllProtocolActionId,
} from "./actions.ts";

export {
  batchProtocolActionId,
  exploreProtocolActionId,
  importAllNotesProtocolActionId,
  importManyProtocolActionId,
  importProtocolActionId,
  openAttachmentProtocolActionId,
  openInReaderProtocolActionId,
  type ProtocolAction,
  protocolActionId,
  protocolActions,
  showInLibraryProtocolActionId,
  updateAllProtocolActionId,
} from "./actions.ts";

const itemID = Schema.String.check(Schema.isPattern(/^\d+$/u)).pipe(
  Schema.decodeTo(Schema.Finite, {
    decode: SchemaGetter.transform(Number),
    encode: SchemaGetter.transform(String),
  }),
);

const sourceIdValue = Schema.String.check(Schema.isPattern(/^[0-9a-f]{8}$/u));

export type UpdateScope = "full" | "metadata";

const updateScopeValue = Schema.Literals([
  "full",
  "metadata",
] satisfies UpdateScope[]).pipe(
  Schema.withDecodingDefault(Effect.succeed<UpdateScope>("full")),
);

const literatureNoteProfileValue = Schema.optionalKey(
  Schema.UndefinedOr(
    Schema.String.check(Schema.isPattern(/^[A-Za-z0-9]{12}$/u)),
  ),
);

export type PaneType = "tab" | "split" | "window";

const paneTypeValue = Schema.optionalKey(
  Schema.UndefinedOr(
    Schema.Literals(["tab", "split", "window"] satisfies PaneType[]),
  ),
);

export const protocolQuerySchema = Schema.Struct({
  item: itemID,
  sourceId: sourceIdValue,
  scope: updateScopeValue,
  profileId: literatureNoteProfileValue,
  paneType: paneTypeValue,
}).pipe(Schema.encodeKeys({ sourceId: "source-id", profileId: "profile" }));

export type ProtocolQuery = typeof protocolQuerySchema.Type;

export function protocolSourceMatches(
  query: { sourceId: string },
  accepted: readonly string[],
): boolean {
  return accepted.includes(query.sourceId);
}

export function buildProtocolUrl(
  action: ProtocolAction,
  item: number,
  options: {
    sourceId: string;
    scope?: UpdateScope;
    profileId?: string;
    paneType?: PaneType;
  },
): string {
  const params = protocolUrlParams({ item: String(item) }, options.sourceId);
  appendScope(params, options.scope);
  appendProfile(params, options.profileId);
  appendPaneType(params, options.paneType);
  return `obsidian://${protocolActionId(action)}?${params}`;
}

function protocolUrlParams(
  params: Record<string, string>,
  sourceId: string,
): URLSearchParams {
  return new URLSearchParams({ ...params, "source-id": sourceId });
}

function appendScope(
  params: URLSearchParams,
  scope: UpdateScope | undefined,
): void {
  if (scope && scope !== "full") params.set("scope", scope);
}

function appendProfile(
  params: URLSearchParams,
  profileId: string | undefined,
): void {
  if (profileId) params.set("profile", profileId);
}

function appendPaneType(
  params: URLSearchParams,
  paneType: PaneType | undefined,
): void {
  if (paneType) params.set("paneType", paneType);
}

const nonEmptyItemIDs = Schema.mutable(Schema.Array(Schema.Finite)).check(
  Schema.isMinLength(1),
);

const dedupe = {
  decode: SchemaGetter.transform((ids: readonly number[]) => [...new Set(ids)]),
  encode: SchemaGetter.transform((ids: number[]) => ids),
};

const batchItems = Schema.String.pipe(
  Schema.decodeTo(Schema.Array(itemID), {
    decode: SchemaGetter.transform((raw: string) =>
      raw.split(",").filter(Boolean),
    ),
    encode: SchemaGetter.transform((ids: readonly string[]) => ids.join(",")),
  }),
  Schema.decodeTo(nonEmptyItemIDs, dedupe),
);

export const protocolBatchQuerySchema = Schema.Struct({
  items: batchItems,
  sourceId: sourceIdValue,
  scope: updateScopeValue,
  profileId: literatureNoteProfileValue,
}).pipe(Schema.encodeKeys({ sourceId: "source-id", profileId: "profile" }));

export type ProtocolBatchQuery = typeof protocolBatchQuerySchema.Type;

export function parseProtocolBatchQuery(
  data: Record<string, unknown>,
): ProtocolBatchQuery {
  return Schema.decodeUnknownSync(protocolBatchQuerySchema)(data);
}

const dedupedItemIDs = Schema.Array(Schema.Int)
  .check(Schema.isMinLength(1))
  .pipe(Schema.decodeTo(Schema.mutable(Schema.Array(Schema.Finite)), dedupe));

export const batchUpdateRequestSchema = Schema.Struct({
  items: dedupedItemIDs,
  scope: updateScopeValue,
  profileId: literatureNoteProfileValue,
}).pipe(Schema.encodeKeys({ profileId: "profile" }));

export type BatchUpdateRequest = typeof batchUpdateRequestSchema.Encoded;

export type ImportMode = "note" | "child";

const importModeValue = Schema.Literals([
  "note",
  "child",
] satisfies ImportMode[]);

export const importProtocolQuerySchema = Schema.Struct({
  item: itemID,
  mode: importModeValue,
  sourceId: sourceIdValue,
}).pipe(Schema.encodeKeys({ sourceId: "source-id" }));

export type ImportProtocolQuery = typeof importProtocolQuerySchema.Type;

export const importManyProtocolQuerySchema = Schema.Struct({
  items: batchItems,
  mode: importModeValue,
  sourceId: sourceIdValue,
}).pipe(Schema.encodeKeys({ sourceId: "source-id" }));

export type ImportManyProtocolQuery = typeof importManyProtocolQuerySchema.Type;

export function parseImportProtocolQuery(
  data: Record<string, unknown>,
): ImportProtocolQuery {
  return Schema.decodeUnknownSync(importProtocolQuerySchema)(data);
}

export function parseImportManyProtocolQuery(
  data: Record<string, unknown>,
): ImportManyProtocolQuery {
  return Schema.decodeUnknownSync(importManyProtocolQuerySchema)(data);
}

export const importNotesRequestSchema = Schema.Struct({
  items: dedupedItemIDs,
  mode: importModeValue,
});

export type ImportNotesRequest = typeof importNotesRequestSchema.Encoded;

export function buildImportProtocolUrl(
  item: number,
  options: { sourceId: string; mode: ImportMode },
): string {
  const params = protocolUrlParams(
    { item: String(item), mode: options.mode },
    options.sourceId,
  );
  return `obsidian://${importProtocolActionId}?${params}`;
}

export function buildImportManyProtocolUrl(
  items: readonly number[],
  options: { sourceId: string; mode: ImportMode },
): string {
  const params = protocolUrlParams(
    { items: items.join(","), mode: options.mode },
    options.sourceId,
  );
  return `obsidian://${importManyProtocolActionId}?${params}`;
}

export function buildBatchProtocolUrl(
  items: readonly number[],
  options: {
    sourceId: string;
    scope?: UpdateScope;
    profileId?: string;
  },
): string {
  const params = protocolUrlParams(
    { items: items.join(",") },
    options.sourceId,
  );
  appendScope(params, options.scope);
  appendProfile(params, options.profileId);
  return `obsidian://${batchProtocolActionId}?${params}`;
}

const zoteroKeyValue = Schema.optionalKey(
  Schema.UndefinedOr(Schema.String.check(Schema.makeFilter(isItemKey))),
);

export const exploreProtocolQuerySchema = Schema.Struct({
  item: itemID,
  annotation: zoteroKeyValue,
  sourceId: sourceIdValue,
  paneType: paneTypeValue,
}).pipe(Schema.encodeKeys({ sourceId: "source-id" }));

export type ExploreProtocolQuery = typeof exploreProtocolQuerySchema.Type;

export function parseExploreProtocolQuery(
  data: Record<string, unknown>,
): ExploreProtocolQuery {
  return Schema.decodeUnknownSync(exploreProtocolQuerySchema)(data);
}

const indexedKeyValue = Schema.String.check(
  Schema.makeFilter((key: string) => parseIndexedKey(key) !== null),
);

export const showInLibraryProtocolQuerySchema = Schema.Struct({
  indexedKey: indexedKeyValue,
}).pipe(Schema.encodeKeys({ indexedKey: "item-key" }));

export function libraryViewUri(key: string, groupID: number | null): string {
  const params = new URLSearchParams({
    "item-key": formatIndexedKey(key, groupID),
  });
  return `obsidian://${showInLibraryProtocolActionId}?${params}`;
}

type ShowInLibraryProtocolQuery = typeof showInLibraryProtocolQuerySchema.Type;

export function parseShowInLibraryProtocolQuery(
  data: Record<string, unknown>,
): ShowInLibraryProtocolQuery {
  return Schema.decodeUnknownSync(showInLibraryProtocolQuerySchema)(data);
}

export const openInReaderProtocolQuerySchema = Schema.Struct({
  indexedKey: indexedKeyValue,
}).pipe(Schema.encodeKeys({ indexedKey: "attachment-key" }));

export function readerUri(key: string, groupID: number | null): string {
  const params = new URLSearchParams({
    "attachment-key": formatIndexedKey(key, groupID),
  });
  return `obsidian://${openInReaderProtocolActionId}?${params}`;
}

const exactLibraryTargetQuerySchema = Schema.Struct({
  "source-id": sourceIdValue,
  library: Schema.optionalKey(
    Schema.UndefinedOr(Schema.String.check(Schema.isPattern(/^\d+$/u))),
  ),
  collection: zoteroKeyValue,
}).pipe(
  Schema.decodeTo(
    Schema.Struct({
      sourceId: Schema.String,
      groupID: Schema.Finite,
      collectionKey: Schema.UndefinedOr(Schema.String),
    }),
    {
      decode: SchemaGetter.transform(
        ({ "source-id": sourceId, library, collection }) => ({
          sourceId,
          groupID: library ? Number(library) : 0,
          collectionKey: collection,
        }),
      ),
      encode: SchemaGetter.transform(
        ({ sourceId, groupID, collectionKey }) => ({
          "source-id": sourceId,
          ...(groupID === 0 || Number.isNaN(groupID)
            ? {}
            : { library: String(groupID) }),
          ...(collectionKey === undefined ? {} : { collection: collectionKey }),
        }),
      ),
    },
  ),
);

export const updateAllProtocolQuerySchema = exactLibraryTargetQuerySchema;

export const importAllNotesProtocolQuerySchema = exactLibraryTargetQuerySchema;

export type UpdateAllProtocolQuery = typeof updateAllProtocolQuerySchema.Type;

export type ImportAllNotesProtocolQuery =
  typeof importAllNotesProtocolQuerySchema.Type;

export function parseUpdateAllProtocolQuery(
  data: Record<string, unknown>,
): UpdateAllProtocolQuery {
  return Schema.decodeUnknownSync(updateAllProtocolQuerySchema)(data);
}

export function parseImportAllNotesProtocolQuery(
  data: Record<string, unknown>,
): ImportAllNotesProtocolQuery {
  return Schema.decodeUnknownSync(importAllNotesProtocolQuerySchema)(data);
}

export function buildUpdateAllProtocolUrl(
  sourceId: string,
  groupID?: number,
  collectionKey?: string,
): string {
  return buildExactLibraryTargetUrl(updateAllProtocolActionId, sourceId, {
    groupID,
    collectionKey,
  });
}

export function buildImportAllNotesProtocolUrl(
  sourceId: string,
  groupID?: number,
  collectionKey?: string,
): string {
  return buildExactLibraryTargetUrl(importAllNotesProtocolActionId, sourceId, {
    groupID,
    collectionKey,
  });
}

function buildExactLibraryTargetUrl(
  actionId: string,
  sourceId: string,
  scope: { groupID?: number; collectionKey?: string },
): string {
  const params = protocolUrlParams({}, sourceId);
  if (scope.groupID !== undefined && scope.groupID !== 0)
    params.set("library", String(scope.groupID));
  if (scope.collectionKey) params.set("collection", scope.collectionKey);
  return `obsidian://${actionId}?${params}`;
}

export function buildExploreProtocolUrl(
  item: number,
  options: { sourceId: string; annotation?: string; paneType?: PaneType },
): string {
  const params = protocolUrlParams({ item: String(item) }, options.sourceId);
  if (options.annotation) params.set("annotation", options.annotation);
  appendPaneType(params, options.paneType);
  return `obsidian://${exploreProtocolActionId}?${params}`;
}

export const openAttachmentProtocolQuerySchema = Schema.Struct({
  item: itemID,
  sourceId: sourceIdValue,
  paneType: paneTypeValue,
}).pipe(Schema.encodeKeys({ sourceId: "source-id" }));

export type OpenAttachmentProtocolQuery =
  typeof openAttachmentProtocolQuerySchema.Type;

export function parseOpenAttachmentProtocolQuery(
  data: Record<string, unknown>,
): OpenAttachmentProtocolQuery {
  return Schema.decodeUnknownSync(openAttachmentProtocolQuerySchema)(data);
}

export function buildOpenAttachmentProtocolUrl(
  item: number,
  options: { sourceId: string; paneType?: PaneType },
): string {
  const params = protocolUrlParams({ item: String(item) }, options.sourceId);
  appendPaneType(params, options.paneType);
  return `obsidian://${openAttachmentProtocolActionId}?${params}`;
}

export function parseProtocolQuery(
  data: Record<string, unknown>,
): ProtocolQuery {
  return Schema.decodeUnknownSync(protocolQuerySchema)(data);
}

export interface PublicLink<A extends string, Q> {
  readonly action: A;
  readonly schema: Schema.Top;
  readonly query: (data: Record<string, unknown>) => Q;
}

const publicLink = <
  const A extends string,
  S extends Schema.Top & Schema.ConstraintDecoder<unknown>,
>(
  action: A,
  schema: S,
): PublicLink<A, S["Type"]> => {
  const decode = Schema.decodeUnknownSync(schema);
  return { action, schema, query: (data) => decode(data) };
};

export const publicLinks = {
  open: publicLink(protocolActionId("open"), protocolQuerySchema),
  update: publicLink(protocolActionId("update"), protocolQuerySchema),
  updateMany: publicLink(batchProtocolActionId, protocolBatchQuerySchema),
  updateAll: publicLink(
    updateAllProtocolActionId,
    updateAllProtocolQuerySchema,
  ),
  importNote: publicLink(importProtocolActionId, importProtocolQuerySchema),
  importNotes: publicLink(
    importManyProtocolActionId,
    importManyProtocolQuerySchema,
  ),
  importAllNotes: publicLink(
    importAllNotesProtocolActionId,
    importAllNotesProtocolQuerySchema,
  ),
  explore: publicLink(exploreProtocolActionId, exploreProtocolQuerySchema),
  openAttachment: publicLink(
    openAttachmentProtocolActionId,
    openAttachmentProtocolQuerySchema,
  ),
  showInLibrary: publicLink(
    showInLibraryProtocolActionId,
    showInLibraryProtocolQuerySchema,
  ),
  openInReader: publicLink(
    openInReaderProtocolActionId,
    openInReaderProtocolQuerySchema,
  ),
} as const;
