import type { SchemaIssue, Stream } from "effect";
import { Effect, Predicate, Schema, SchemaGetter } from "effect";
import type { RpcClient, RpcClientError } from "effect/rpc";
import { Rpc, RpcGroup } from "effect/rpc";
import { Transferable } from "effect/workers";

import type {
  Annotation,
  AnnotationSources,
  AnnotViewAttachment,
  Attachment,
  AttachmentFile,
  AttachmentPathEntry,
  AttachmentSyncState,
  ChildNote,
  Creator,
  getItemDisplayRefByID,
  Item,
  ItemBaseFields,
  ItemFacets,
  ItemTag,
  Library,
  Note,
  NoteSource,
  SearchHitItem,
  TemplateCollection,
  ZoteroDatabaseIdentity,
} from "@zotlit/db";
import type { AnnotationPositionRaw } from "@zotlit/db";
import { NativeAddonStatusSchema } from "@zotlit/plugin-kernel/worker/native-addon-status.ts";
import type { DurableAnchor, PdfLocator } from "@zotlit/shared/anchor";
import type { LogicalPage } from "@zotlit/shared/document-view";
import { Count, Md5 } from "@zotlit/zotero-api/object";
import { WEB_API_ORIGIN } from "@zotlit/zotero-api/origin";
import type { ItemFields } from "@zotlit/zotero-types";

import type {
  CitationLookupWireAnswer,
  CitekeyResolution,
  SnapshotItem,
} from "./citation-lookup.ts";
import { DbUnavailable, ReadTooLarge } from "./db-unavailable.ts";
import { Instant } from "./instant-codec.ts";
import type {
  ItemQueryAnswer,
  ItemQueryDiagnostic,
  ItemQueryJob,
  ItemQueryMeasurement,
  ItemQuerySummary,
  ItemQueryTypedJob,
} from "./item-query.ts";
import type { LibraryScope } from "./library-scope.ts";
import { libraryScopeWire } from "./library-scope.ts";
import { DecodedQuery, DecodedValues } from "./query-codec.ts";
import {
  SearchComponentMissing,
  SearchIndexBuilding,
  SearchIndexIncomplete,
} from "./search-index-building.ts";
import { SearchIndexStateSchema } from "./search-index-state.ts";
import type { ItemSnapshot } from "./snapshot/types.ts";
import { SourceIdentitySchema } from "./source-identity.ts";

type Expect<T extends true> = T;
type Equals<A, B> = [A, B] extends [B, A] ? true : false;

function rawInt<T extends number>() {
  return Schema.declare((u: unknown): u is T => Predicate.isNumber(u));
}

function jsonObject<T extends object>() {
  return Schema.declare((u: unknown): u is T => Predicate.isObject(u));
}

const QueryJobSchema = jsonObject<ItemQueryJob>().pipe(
  Schema.decodeTo(jsonObject<ItemQueryJob>(), {
    decode: SchemaGetter.transformEffect((job: ItemQueryJob) =>
      codeRequest(job, Schema.decodeUnknownEffect),
    ),
    encode: SchemaGetter.transformEffect((job: ItemQueryJob) =>
      codeRequest(job, Schema.encodeUnknownEffect),
    ),
  }),
);

function codeRequest(
  job: ItemQueryJob,
  code: typeof Schema.decodeUnknownEffect,
): Effect.Effect<ItemQueryJob, SchemaIssue.Issue> {
  const request =
    "query" in job && job.query
      ? code(DecodedQuery)(job.query).pipe(
          Effect.map((query): ItemQueryJob => ({ ...job, query })),
        )
      : "values" in job && job.values
        ? code(DecodedValues)(job.values).pipe(
            Effect.map((values): ItemQueryJob => ({ ...job, values })),
          )
        : Effect.succeed(job);
  return Effect.mapError(request, (error) => error.issue);
}

export {
  DbUnavailable,
  ReadTooLarge,
  SearchComponentMissing,
  SearchIndexBuilding,
  SearchIndexIncomplete,
};
export {
  progressStep,
  READY,
  sameSearchIndexState,
} from "./search-index-state.ts";
export type {
  SearchComponentName,
  SearchIndexState,
} from "./search-index-state.ts";

export class SnapshotExpired extends Schema.TaggedError<
  SnapshotExpired,
  { readonly brand: unique symbol }
>()("SnapshotExpired", { snapshot: Schema.String }) {}

export const ReadError = Schema.Union([
  DbUnavailable,
  ReadTooLarge,
  SnapshotExpired,
]);

export class QueryFailed extends Schema.TaggedError<
  QueryFailed,
  { readonly brand: unique symbol }
>()("QueryFailed", {
  diagnostic: jsonObject<ItemQueryDiagnostic>(),
  measurement: Schema.optionalKey(jsonObject<ItemQueryMeasurement>()),
}) {}

export const QueryAnswerPartSchema = Schema.Union([
  Schema.TaggedStruct("Head", { summary: jsonObject<ItemQuerySummary>() }),
  Schema.TaggedStruct("Chunk", { bytes: Transferable.Uint8Array }),
  Schema.TaggedStruct("Trace", {
    measurement: jsonObject<ItemQueryMeasurement>(),
  }),
]);
export type QueryAnswerPart = typeof QueryAnswerPartSchema.Type;

export const LibrarySchema = Schema.Struct({
  libraryID: Schema.Int,
  type: Schema.Literals(["user", "group"]),
  version: Schema.Int,
  clientVersion: Schema.NullOr(Schema.Int),
  groupID: Schema.NullOr(Schema.Int),
  name: Schema.NullOr(Schema.String),
});
type _Library = Expect<Equals<typeof LibrarySchema.Type, Library>>;

const CreatorSchema = Schema.Struct({
  firstName: Schema.NullOr(Schema.String),
  lastName: Schema.NullOr(Schema.String),
  creatorType: Schema.String,
  fieldMode: rawInt<Creator["fieldMode"]>(),
});
type _Creator = Expect<Equals<typeof CreatorSchema.Type, Creator>>;

export const ItemSchema = Schema.Struct({
  itemID: Schema.Int,
  libraryID: Schema.Int,
  key: Schema.String,
  indexedKey: Schema.String,
  dateAdded: Instant,
  dateModified: Instant,
  creators: Schema.mutable(Schema.Array(CreatorSchema)),
  primaryCreatorType: Schema.NullOr(Schema.String),
  customFields: Schema.ReadonlyMap(Schema.String, Schema.NullOr(Schema.String)),
  fields: jsonObject<ItemFields>(),
  baseFields: jsonObject<ItemBaseFields>(),
  venue: Schema.NullOr(Schema.String),
  groupID: Schema.NullOr(Schema.Int),
});
type _Item = Expect<Equals<typeof ItemSchema.Type, Item>>;

export const AttachmentSchema = Schema.Struct({
  itemID: Schema.Int,
  libraryID: Schema.Int,
  groupID: Schema.NullOr(Schema.Int),
  key: Schema.String,
  indexedKey: Schema.String,
  parentItemID: Schema.NullOr(Schema.Int),
  path: Schema.NullOr(Schema.String),
  contentType: Schema.NullOr(Schema.String),
  linkMode: Schema.NullOr(rawInt<NonNullable<Attachment["linkMode"]>>()),
  dateAdded: Instant,
  dateModified: Instant,
});
type _Attachment = Expect<Equals<typeof AttachmentSchema.Type, Attachment>>;

export const AttachmentPathEntrySchema = Schema.Struct({
  itemID: Schema.Int,
  groupID: Schema.NullOr(Schema.Int),
  key: Schema.String,
  indexedKey: Schema.String,
  path: Schema.NullOr(Schema.String),
  contentType: Schema.NullOr(Schema.String),
  linkMode: rawInt<AttachmentPathEntry["linkMode"]>(),
  parentIndexedKey: Schema.NullOr(Schema.String),
});
type _AttachmentPathEntry = Expect<
  Equals<typeof AttachmentPathEntrySchema.Type, AttachmentPathEntry>
>;

export const AttachmentFileSchema = Schema.Struct({
  md5: Md5,
  mtime: Count,
  size: Schema.NullOr(Count),
});
type _AttachmentFile = Expect<
  Equals<typeof AttachmentFileSchema.Type, AttachmentFile>
>;

export const AttachmentSyncStateSchema = Schema.Struct({
  key: Schema.String,
  syncState: Schema.Int,
  linkMode: Schema.NullOr(rawInt<AttachmentSyncState["linkMode"] & number>()),
  path: Schema.NullOr(Schema.String),
  syncedMd5: Schema.NullOr(Schema.String),
  serverMd5: Schema.NullOr(Schema.String),
});
type _AttachmentSyncState = Expect<
  Equals<typeof AttachmentSyncStateSchema.Type, AttachmentSyncState>
>;

type TagType = ItemTag["type"];

export const AnnotationSchema = Schema.Struct({
  groupID: Schema.NullOr(Schema.Int),
  itemID: Schema.Int,
  key: Schema.String,
  indexedKey: Schema.String,
  libraryID: Schema.Int,
  dateAdded: Instant,
  dateModified: Instant,
  version: Schema.Int,
  syncedVersion: Schema.Int,
  type: rawInt<Annotation["type"]>(),
  text: Schema.NullOr(Schema.String),
  comment: Schema.NullOr(Schema.String),
  color: Schema.NullOr(Schema.String),
  pageLabel: Schema.NullOr(Schema.String),
  tags: Schema.mutable(Schema.Array(Schema.String)),
  tagDetails: Schema.optionalKey(
    Schema.mutable(
      Schema.Array(
        Schema.Struct({ name: Schema.String, type: rawInt<TagType>() }),
      ),
    ),
  ),
  sortIndex: Schema.String,
  position: jsonObject<AnnotationPositionRaw>(),
  authorName: Schema.NullOr(Schema.String),
  isExternal: Schema.Boolean,
  createdByUserID: Schema.NullOr(Schema.Int),
  parentItemID: Schema.Int,
  parentKey: Schema.String,
});
type _Annotation = Expect<Equals<typeof AnnotationSchema.Type, Annotation>>;

export const ChildNoteSchema = Schema.Struct({
  groupID: Schema.NullOr(Schema.Int),
  itemID: Schema.Int,
  libraryID: Schema.Int,
  key: Schema.String,
  indexedKey: Schema.String,
  parentItemID: Schema.NullOr(Schema.Int),
  title: Schema.NullOr(Schema.String),
  dateModified: Instant,
});
type _ChildNote = Expect<Equals<typeof ChildNoteSchema.Type, ChildNote>>;

export const NoteSchema = Schema.Struct({
  ...ChildNoteSchema.fields,
  note: Schema.NullOr(Schema.String),
  dateAdded: Instant,
});
type _Note = Expect<Equals<typeof NoteSchema.Type, Note>>;

const ItemTagSchema = Schema.Struct({
  itemID: Schema.Int,
  tag: Schema.Struct({ tagID: Schema.Int, name: Schema.String }),
  type: rawInt<TagType>(),
});
type _ItemTag = Expect<Equals<typeof ItemTagSchema.Type, ItemTag>>;

const TemplateCollectionSchema = Schema.Struct({
  key: Schema.String,
  name: Schema.String,
  path: Schema.Array(Schema.String),
});
type _TemplateCollection = Expect<
  Equals<typeof TemplateCollectionSchema.Type, TemplateCollection>
>;

const TagsByItemID = Schema.ReadonlyMap(
  Schema.Int,
  Schema.Array(ItemTagSchema),
);

export const NoteSourceSchema = Schema.Struct({
  item: ItemSchema,
  username: Schema.NullOr(Schema.String),
  attachments: Schema.Array(AttachmentSchema),
  annotationsByAttachment: Schema.ReadonlyMap(
    Schema.Int,
    Schema.Array(AnnotationSchema),
  ),
  tagsByItemID: TagsByItemID,
  collectionsByItemID: Schema.ReadonlyMap(
    Schema.Int,
    Schema.Array(TemplateCollectionSchema),
  ),
  relatedItems: Schema.Array(ItemSchema),
  childNotes: Schema.Array(ChildNoteSchema),
});
type _NoteSource = Expect<Equals<typeof NoteSourceSchema.Type, NoteSource>>;

const ItemFacetsSchema = Schema.Struct({
  tags: Schema.Array(ItemTagSchema),
  collections: Schema.Array(TemplateCollectionSchema),
});
type _ItemFacets = Expect<Equals<typeof ItemFacetsSchema.Type, ItemFacets>>;

export const AnnotationSourcesSchema = Schema.Struct({
  annotations: Schema.Array(AnnotationSchema),
  attachments: Schema.Array(AttachmentSchema),
  parentItems: Schema.Array(ItemSchema),
  tagsByItemID: TagsByItemID,
  username: Schema.NullOr(Schema.String),
});
type _AnnotationSources = Expect<
  Equals<typeof AnnotationSourcesSchema.Type, AnnotationSources>
>;

export const ItemDisplayRefSchema = Schema.Struct({
  itemID: Schema.Int,
  libraryID: Schema.Int,
  key: Schema.String,
  groupID: Schema.NullOr(Schema.Int),
  indexedKey: Schema.String,
  title: Schema.NullOr(Schema.String),
});
type _ItemDisplayRef = Expect<
  Equals<
    typeof ItemDisplayRefSchema.Type,
    NonNullable<ReturnType<typeof getItemDisplayRefByID>>
  >
>;

export const WorkLabelSourceSchema = Schema.Struct({
  libraryID: Schema.Int,
  creators: Schema.mutable(Schema.Array(CreatorSchema)),
  primaryCreatorType: Schema.NullOr(Schema.String),
  title: Schema.NullOr(Schema.String),
  shortTitle: Schema.NullOr(Schema.String),
  date: Schema.NullOr(Schema.String),
});
export type WorkLabelSource = typeof WorkLabelSourceSchema.Type;

export const AnnotViewAttachmentSchema = Schema.Struct({
  itemID: Schema.Int,
  indexedKey: Schema.String,
  path: Schema.NullOr(Schema.String),
  annotCount: Schema.Int,
});
type _AnnotViewAttachment = Expect<
  Equals<typeof AnnotViewAttachmentSchema.Type, AnnotViewAttachment>
>;

export const ReaderTargetKeysSchema = Schema.Struct({
  attachmentKey: Schema.String,
  itemKey: Schema.NullOr(Schema.String),
  selected: Schema.Array(Schema.String),
});

const MatchRangesSchema = Schema.mutable(
  Schema.Array(Schema.mutable(Schema.Tuple([Schema.Int, Schema.Int]))),
);

export const FieldMatchSchema = Schema.Struct({
  field: Schema.Literals([
    "shortTitle",
    "creators",
    "venue",
    "year",
    "citationKey",
  ]),
  text: Schema.String,
  ranges: MatchRangesSchema,
});
export type FieldMatch = typeof FieldMatchSchema.Type;
export type MatchedField = FieldMatch["field"];

export const SearchHitSchema = Schema.Struct({
  item: jsonObject<SearchHitItem>(),
  matches: MatchRangesSchema,
  fieldMatches: Schema.mutable(Schema.Array(FieldMatchSchema)),
});
export type SearchHit = typeof SearchHitSchema.Type;

export const DatabaseIdentitySchema = Schema.Struct({
  userID: Schema.NullOr(Schema.Int),
  localUserKey: Schema.NullOr(Schema.String),
  serverID: Schema.NullOr(Schema.String),
});
type _DatabaseIdentity = Expect<
  Equals<typeof DatabaseIdentitySchema.Type, ZoteroDatabaseIdentity>
>;

export const ItemSnapshotRequestSchema = Schema.Struct({
  selection: Schema.Struct({
    library: Schema.Union([
      Schema.Struct({ type: Schema.Literal("personal") }),
      Schema.Struct({ type: Schema.Literal("group"), groupID: Schema.Int }),
    ]),
    key: Schema.String,
  }),
  provenance: Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("sample"),
      id: Schema.String,
      source: Schema.optionalKey(Schema.String),
    }),
    Schema.Struct({
      kind: Schema.Literal("connected"),
      installationId: Schema.String,
      vault: Schema.String,
    }),
  ]),
  vaultTargets: Schema.optionalKey(
    Schema.Struct({
      notes: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
      attachments: Schema.optionalKey(
        Schema.Record(Schema.String, Schema.String),
      ),
      annotationImages: Schema.optionalKey(
        Schema.Record(Schema.String, Schema.String),
      ),
    }),
  ),
});

const readerConfig = {
  logLevel: Schema.NullOr(
    Schema.Literals(["trace", "debug", "info", "warning", "error", "fatal"]),
  ),
};

export const FileReadsConfigSchema = Schema.Struct({
  source: Schema.optionalKey(Schema.Literal("file")),
  databasePath: Schema.String,
  sourceId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** The base directory of Zotero for linked files. */
  baseAttachmentPath: Schema.optionalKey(Schema.NullOr(Schema.String)),
  readMode: Schema.Literals(["auto", "reflink", "copy", "immutable"]),
  autoRefresh: Schema.Boolean,
  searchIndex: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        library: Schema.String,
        version: Schema.Int,
        path: Schema.String,
        /** The file of the PDF Text store. All vaults of the device share it. */
        pdfTextPath: Schema.optionalKey(Schema.String),
      }),
    ),
  ),
  ...readerConfig,
});
export type FileReadsConfig = typeof FileReadsConfigSchema.Type;

export const WebApiReadsConfigSchema = Schema.Struct({
  source: Schema.Literal("web-api"),
  /** With no key, the source reads the stored copy and refuses each sync before a request. */
  apiKey: Schema.optionalKey(Schema.RedactedFromValue(Schema.String)),
  baseUrl: Schema.String.pipe(
    Schema.optionalKey,
    Schema.withDecodingDefaultKey(Effect.succeed(WEB_API_ORIGIN)),
  ),
  poolDirectory: Schema.String,
  zoteroLocale: Schema.optionalKey(Schema.String),
  consentedUserID: Schema.optionalKey(Schema.Int),
  ...readerConfig,
});
export type WebApiReadsConfig = typeof WebApiReadsConfigSchema.Type;

export const ReadsConfigSchema = Schema.Union([
  FileReadsConfigSchema,
  WebApiReadsConfigSchema,
]);
export type ReadsConfig = typeof ReadsConfigSchema.Type;

export function fileConfigOf(
  config: ReadsConfig | null,
): FileReadsConfig | null {
  return config === null || config.source === "web-api" ? null : config;
}

export type ConfiguredReadMode = FileReadsConfig["readMode"];

export const WorkerInitSchema = Schema.Struct({
  ...FileReadsConfigSchema.fields,
  snapshotOwner: Schema.String,
  deferOpen: Schema.Boolean,
  nativeAddon: NativeAddonStatusSchema,
  logs: Transferable.MessagePort,
});

const readMode = {
  readMode: Schema.optionalKey(
    Schema.Literals(["reflink", "copy", "immutable"]),
  ),
};
export type EffectiveReadMode = NonNullable<(typeof readMode.readMode)["Type"]>;

export const SearchFileSchema = Schema.Literals(["index", "pdf-texts"]);
export type SearchFile = typeof SearchFileSchema.Type;

export const ChangeEventSchema = Schema.Union([
  Schema.TaggedStruct("state", {
    state: Schema.Literals(["loading", "ready", "degraded"]),
    error: Schema.NullOr(DbUnavailable),
    ...readMode,
    moved: Schema.optionalKey(Schema.UndefinedOr(Schema.Boolean)),
    served: Schema.optionalKey(Schema.UndefinedOr(Schema.Boolean)),
  }),
  Schema.TaggedStruct("changed", {
    ...readMode,
    items: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
  Schema.TaggedStruct("degraded", {
    error: DbUnavailable,
    served: Schema.optionalKey(Schema.UndefinedOr(Schema.Boolean)),
  }),
  Schema.TaggedStruct("refresh-failed", {
    error: DbUnavailable,
    moved: Schema.Boolean,
  }),
  Schema.TaggedStruct("refreshing", { active: Schema.Boolean }),
  Schema.TaggedStruct("db-file-missing", {}),
  Schema.TaggedStruct("search-index", { state: SearchIndexStateSchema }),
  /** A file of the search was damaged. ZotLit deleted it and makes it again. */
  Schema.TaggedStruct("search-file-replaced", { file: SearchFileSchema }),
  /** ZotLit started to read the PDFs after an answer without some of them, or all PDFs are read and the search for the citations in them ended. */
  Schema.TaggedStruct("citations-state-changed", {}),
  Schema.TaggedStruct("pdf-file-changed", {}),
]);
export type ChangeEvent = typeof ChangeEventSchema.Type;

export const SnapshotId = Schema.String.pipe(Schema.brand("SnapshotId"));
export type SnapshotId = typeof SnapshotId.Type;

const snapshot = { snapshot: Schema.optionalKey(SnapshotId) };

const CitationItemSchema = Schema.Struct({
  itemID: Schema.Int,
  libraryID: Schema.Int,
  key: Schema.String,
  indexedKey: Schema.String,
});
type _CitationItem = Expect<
  Equals<typeof CitationItemSchema.Type, SnapshotItem>
>;
const CitationResolutionSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("missing") }),
  Schema.Struct({ kind: Schema.Literal("unique"), item: CitationItemSchema }),
  Schema.Struct({
    kind: Schema.Literal("ambiguous"),
    candidates: Schema.Array(CitationItemSchema),
  }),
]);
type _CitationResolution = Expect<
  Equals<typeof CitationResolutionSchema.Type, CitekeyResolution>
>;
const CitationScopeSchema = Schema.NullOr(libraryScopeWire);
type _CitationScope = Expect<
  Equals<typeof CitationScopeSchema.Type, LibraryScope | null>
>;
const CitationLookupAnswerSchema = Schema.Struct({
  revision: Schema.String,
  citekeys: Schema.ReadonlyMap(Schema.String, CitationResolutionSchema),
  indexedKeys: Schema.ReadonlyMap(Schema.String, Schema.NullOr(Schema.String)),
  annotationKeys: Schema.ReadonlyMap(
    Schema.String,
    Schema.NullOr(
      Schema.Struct({
        indexedKey: Schema.String,
        citekey: Schema.NullOr(Schema.String),
      }),
    ),
  ),
});
type _CitationLookupAnswer = Expect<
  Equals<typeof CitationLookupAnswerSchema.Type, CitationLookupWireAnswer>
>;

const PdfAttachmentSchema = Schema.Struct({
  itemID: Schema.Int,
  libraryID: Schema.Int,
  key: Schema.String,
});

const FileStampSchema = Schema.Struct({
  size: Schema.Int,
  modifiedMs: Schema.Int,
});

const StoredPdfsSchema = Schema.Struct({
  searchable: Schema.Int,
  unindexed: Schema.Int,
});

const PdfCountsSchema = Schema.Struct({
  ...StoredPdfsSchema.fields,
  unread: Schema.Int,
  noText: Schema.Int,
  fileMissing: Schema.Int,
});

const PdfFileStateSchema = Schema.Struct({
  itemID: Schema.Int,
  file: Schema.Literals(["unread", "read", "failed", "missing"]),
});

export const LibraryPdfSchema = Schema.Struct({
  ...PdfAttachmentSchema.fields,
  indexedKey: Schema.String,
  /** The file that the stored text is from. Null: the store has no text of this PDF. */
  held: Schema.NullOr(FileStampSchema),
});
export type LibraryPdf = typeof LibraryPdfSchema.Type;

export const PdfTextFileSchema = Schema.Struct({
  ...PdfAttachmentSchema.fields,
  size: Schema.Int,
  modifiedMs: Schema.Int,
  md5: Schema.String,
});
export type PdfTextFile = typeof PdfTextFileSchema.Type;

/** No part: the Reader cannot open the PDF. */
export const PdfTextRecordSchema = Schema.Struct({
  parts: Schema.Array(Schema.String),
  pageCount: Schema.Int,
  textPages: Schema.Int,
});
export type PdfTextRecord = typeof PdfTextRecordSchema.Type;

export const PdfWithTextSchema = Schema.Struct({
  key: Schema.String,
  /** The library at zotero.org. Null: this Zotero never synced, so My Library has no ID there. */
  library: Schema.NullOr(
    Schema.Struct({
      type: Schema.Literals(["user", "group"]),
      id: Schema.Int,
    }),
  ),
  textID: Schema.Int,
  md5: Schema.String,
  pageCount: Schema.Int,
  textPages: Schema.Int,
});
export type PdfWithText = typeof PdfWithTextSchema.Type;

/** Null: this source keeps no PDF text. */
export const PdfTextFactsSchema = Schema.NullOr(
  Schema.TaggedUnion({
    Unread: {
      /**
       * "changed": the store has only the text of an earlier file.
       * "missing": the last `PdfTextProgress` said that the file is not on this computer.
       */
      file: Schema.Literals(["unread", "changed", "missing"]),
    },
    /** The store has the text, and can give it after it indexes the pages. */
    Unindexed: {},
    Read: {
      /** 0 for a PDF that the Reader cannot open. */
      pageCount: Schema.Int,
      /** 0 for a PDF with no text, such as a scan. */
      textPages: Schema.Int,
      /** One for each page, in the order of the file. Null: ZotLit knows no label. */
      pageLabels: Schema.Array(Schema.NullOr(Schema.String)),
    },
  }),
);
export type PdfTextFacts = typeof PdfTextFactsSchema.Type;

export const PdfFileSchema = Schema.Struct({
  indexedKey: Schema.String,
  file: Schema.NullOr(Schema.String),
});

export const PdfTargetSchema = Schema.TaggedUnion({
  /** No such record, or it is in the trash. */
  NoRecord: {},
  NoPdf: {},
  SeveralPdfs: { pdfs: Schema.Array(PdfFileSchema) },
  NotAPdf: { indexedKey: Schema.String },
  NoPaper: { indexedKey: Schema.String },
  Pdf: {
    itemID: Schema.Int,
    pdf: PdfFileSchema,
    paper: Schema.Struct({
      indexedKey: Schema.String,
      title: Schema.NullOr(Schema.String),
    }),
    annotation: Schema.NullOr(
      Schema.Struct({
        indexedKey: Schema.String,
        type: Schema.String,
        pageLabel: Schema.NullOr(Schema.String),
        text: Schema.NullOr(Schema.String),
        comment: Schema.NullOr(Schema.String),
        /** The indexes of its pages, from `first` on and below `end`. Null: its position names no page. */
        pages: Schema.NullOr(
          Schema.Struct({ first: Schema.Int, end: Schema.Int }),
        ),
      }),
    ),
  },
});
export type PdfTarget = typeof PdfTargetSchema.Type;

export const PdfOutlineEntrySchema = Schema.Struct({
  title: Schema.String,
  /** From 1. */
  level: Schema.Int,
  /** Null: the entry leads to no page of the file. */
  pageIndex: Schema.NullOr(Schema.Int),
});
export type PdfOutlineEntry = typeof PdfOutlineEntrySchema.Type;

export const UnoutlinedPdfSchema = Schema.Struct({
  textID: Schema.Int,
  md5: Schema.String,
});
export type UnoutlinedPdf = typeof UnoutlinedPdfSchema.Type;

/** The pages from index `first` on and below `end`. */
export const PdfPagesRequestSchema = Schema.Struct({
  itemID: Schema.Int,
  first: Schema.Int,
  end: Schema.Int,
  /** The read stops after the part of the record that reaches it, so the texts can be longer. */
  maxCharacters: Schema.Int,
  /** Also gives the rest of a paragraph that starts before `first`. */
  withRunIn: Schema.Boolean,
});
export type PdfPagesRequest = typeof PdfPagesRequestSchema.Type;

const CitingPaperCountsSchema = Schema.Struct({
  /** By the key of the cited paper. A paper with none has no entry. */
  counts: Schema.ReadonlyMap(Schema.String, Schema.Int),
  /** False while a PDF waits for its text, or for the search for citations in it. */
  settled: Schema.Boolean,
  /** While the reading of PDFs is off, the PDFs of the scope that are on this computer and have no text yet: each can add to the counts. */
  unreadPdfs: Schema.Int,
});
export type CitingPaperCounts = typeof CitingPaperCountsSchema.Type;

const TextRangeSchema = Schema.Tuple([Schema.Int, Schema.Int]);

const MarkedTextSchema = Schema.Struct({
  text: Schema.String,
  ranges: Schema.Array(TextRangeSchema),
});

export const PdfAnchorSchema: Schema.Codec<DurableAnchor<PdfLocator>> =
  Schema.Struct({
    exact: Schema.String,
    prefix: Schema.String,
    suffix: Schema.String,
    hint: Schema.Struct({
      kind: Schema.Literal("pdf"),
      pageIndex: Schema.Int,
      endPageIndex: Schema.optionalKey(Schema.Int),
      at: Schema.optionalKey(Schema.Finite),
      md5: Schema.optionalKey(Schema.String),
    }),
  });

const LogicalPageSchema: Schema.Codec<LogicalPage> = Schema.Struct({
  quality: Schema.Literals([
    "read",
    "scanned-no-text",
    "broken-cmap",
    "failed",
  ]),
  continuesEarlierBlock: Schema.optionalKey(Schema.Literal(true)),
  blocks: Schema.Array(
    Schema.Struct({
      text: Schema.String,
      anchor: PdfAnchorSchema,
      continuesEarlierPage: Schema.optionalKey(Schema.Literal(true)),
    }),
  ),
});

const placeInPdf = {
  attachmentKey: Schema.String,
  pageIndex: Schema.Int,
  pageLabel: Schema.NullOr(Schema.String),
  anchor: PdfAnchorSchema,
};

/** Where a paper cites another one. */
const CitationPlaceSchema = Schema.TaggedUnion({
  /** A sentence of the body. */
  Mention: {
    ...placeInPdf,
    /** The sentence, with the marker of the citation, such as "[3–7]", as its range. */
    text: MarkedTextSchema,
    /** How many times the body cites the paper. */
    count: Schema.Int,
  },
  /** The reference list, because ZotLit is sure of no sentence. */
  Reference: {
    ...placeInPdf,
    /** The part of the page around the reference, with the words that name the cited paper as its range. */
    text: MarkedTextSchema,
  },
});
export type CitationPlace = typeof CitationPlaceSchema.Type;

/** Two papers, each by the keys of one or more of its items. */
const CitationPairSchema = Schema.Struct({
  citing: Schema.Array(Schema.String),
  cited: Schema.Array(Schema.String),
});
export type CitationPair = typeof CitationPairSchema.Type;

const CitingPaperSchema = Schema.Struct({
  indexedKey: Schema.String,
  title: Schema.String,
  place: CitationPlaceSchema,
});
export type CitingPaper = typeof CitingPaperSchema.Type;

export class ZoteroReads extends RpcGroup.make(
  Rpc.make("CancelItemQuery", {
    payload: { id: Schema.String, ...snapshot },
    success: Schema.Void,
  }),
  Rpc.make("ItemQuery", {
    payload: { job: jsonObject<ItemQueryTypedJob>(), ...snapshot },
    success: jsonObject<ItemQueryAnswer>(),
    error: Schema.Union([DbUnavailable, ReadTooLarge, SnapshotExpired]),
  }),
  Rpc.make("QueryAnswer", {
    payload: { job: QueryJobSchema, ...snapshot },
    success: QueryAnswerPartSchema,
    error: Schema.Union([
      DbUnavailable,
      ReadTooLarge,
      SnapshotExpired,
      QueryFailed,
    ]),
    stream: true,
  }),
  Rpc.make("CitationLookup", {
    payload: {
      scope: CitationScopeSchema,
      citekeys: Schema.optionalKey(Schema.Array(Schema.String)),
      indexedKeys: Schema.optionalKey(Schema.Array(Schema.String)),
      annotationKeys: Schema.optionalKey(Schema.Array(Schema.String)),
    },
    success: CitationLookupAnswerSchema,
    error: Schema.Union([DbUnavailable, ReadTooLarge]),
  }),
  Rpc.make("CitedItems", {
    payload: {
      scope: CitationScopeSchema,
      citekeys: Schema.optionalKey(Schema.Array(Schema.String)),
      annotationKeys: Schema.optionalKey(Schema.Array(Schema.String)),
    },
    success: Schema.Array(Schema.String),
    error: Schema.Union([DbUnavailable, ReadTooLarge]),
  }),
  Rpc.make("Libraries", {
    payload: snapshot,
    success: Schema.mutable(Schema.Array(LibrarySchema)),
    error: ReadError,
  }),
  Rpc.make("LocalReadOnlyLibraries", {
    payload: snapshot,
    success: Schema.Array(
      Schema.Struct({ groupID: Schema.NullOr(Schema.Int) }),
    ),
    error: ReadError,
  }),
  Rpc.make("ConnectionReadout", {
    payload: snapshot,
    success: Schema.Struct({ itemCount: Schema.Int }),
    error: ReadError,
  }),
  Rpc.make("ItemHydrationSizes", {
    payload: { indexedKeys: Schema.Array(Schema.String), ...snapshot },
    success: Schema.ReadonlyMap(Schema.String, Schema.Int),
    error: ReadError,
  }),
  Rpc.make("ItemsByIndexedKeys", {
    payload: { indexedKeys: Schema.Array(Schema.String), ...snapshot },
    success: Schema.ReadonlyMap(Schema.String, ItemSchema),
    error: ReadError,
  }),
  Rpc.make("NoteSource", {
    payload: {
      itemID: Schema.Int,
      username: Schema.optionalKey(Schema.NullOr(Schema.String)),
      ...snapshot,
    },
    success: Schema.NullOr(NoteSourceSchema),
    error: ReadError,
  }),
  Rpc.make("ItemFacets", {
    payload: {
      items: Schema.Array(
        Schema.Struct({ itemID: Schema.Int, libraryID: Schema.Int }),
      ),
      ...snapshot,
    },
    success: Schema.Array(
      Schema.Struct({ itemID: Schema.Int, facets: ItemFacetsSchema }),
    ),
    error: ReadError,
    stream: true,
  }),
  Rpc.make("AnnotationSources", {
    payload: {
      libraryID: Schema.Int,
      keys: Schema.Array(Schema.String),
      username: Schema.optionalKey(Schema.NullOr(Schema.String)),
      ...snapshot,
    },
    success: AnnotationSourcesSchema,
    error: ReadError,
  }),
  Rpc.make("AnnotationsOfAttachments", {
    payload: { attachmentKeys: Schema.Array(Schema.String), ...snapshot },
    success: Schema.Array(
      Schema.Struct({
        attachmentKey: Schema.String,
        attachment: Schema.NullOr(AttachmentSchema),
        annotations: Schema.Array(AnnotationSchema),
        accountUserID: Schema.NullOr(Schema.Int),
      }),
    ),
    error: ReadError,
  }),
  Rpc.make("AttachmentsOf", {
    payload: { itemIDs: Schema.Array(Schema.Int), ...snapshot },
    success: Schema.Array(AttachmentSchema),
    error: ReadError,
  }),
  Rpc.make("DisplayRefs", {
    payload: {
      itemIDs: Schema.Array(Schema.Int),
      ...snapshot,
    },
    success: Schema.Array(
      Schema.Struct({
        itemID: Schema.Int,
        ref: Schema.NullOr(ItemDisplayRefSchema),
      }),
    ),
    error: ReadError,
    stream: true,
  }),
  Rpc.make("NoteBodies", {
    payload: {
      libraryID: Schema.Int,
      keys: Schema.Array(Schema.String),
      ...snapshot,
    },
    success: Schema.Array(NoteSchema),
    error: ReadError,
  }),
  Rpc.make("WorkLabels", {
    payload: { indexedKeys: Schema.Array(Schema.String), ...snapshot },
    success: Schema.ReadonlyMap(Schema.String, WorkLabelSourceSchema),
    error: ReadError,
  }),
  Rpc.make("AttachmentPathIndex", {
    payload: snapshot,
    success: Schema.Array(AttachmentPathEntrySchema),
    error: ReadError,
    stream: true,
  }),
  Rpc.make("Changes", {
    success: ChangeEventSchema,
    stream: true,
  }),
  Rpc.make("Snapshot", {
    success: SnapshotId,
    error: DbUnavailable,
    stream: true,
  }),
  Rpc.make("Refresh", { error: DbUnavailable }),
  Rpc.make("Configure", { payload: ReadsConfigSchema }),
  Rpc.make("SearchIndexStatus", { success: SearchIndexStateSchema }),
  Rpc.make("Ping", {}),
  Rpc.make("AttachmentFile", {
    payload: { attachmentKey: Schema.String, ...snapshot },
    success: Schema.NullOr(AttachmentFileSchema),
    error: ReadError,
  }),
  /** Of these attachments, the ones that the library has and that Zotero never synced a file for. */
  Rpc.make("AttachmentsWithoutFile", {
    payload: { attachmentKeys: Schema.Array(Schema.String), ...snapshot },
    success: Schema.Array(Schema.String),
    error: ReadError,
  }),
  Rpc.make("AttachmentSyncStates", {
    payload: { attachmentKeys: Schema.Array(Schema.String), ...snapshot },
    success: Schema.ReadonlyMap(Schema.String, AttachmentSyncStateSchema),
    error: ReadError,
  }),
  Rpc.make("AttachmentsByKeys", {
    payload: {
      libraryID: Schema.Int,
      keys: Schema.Array(Schema.String),
      ...snapshot,
    },
    success: Schema.Array(AttachmentSchema),
    error: ReadError,
  }),
  Rpc.make("SearchItems", {
    payload: {
      libraryIDs: Schema.Array(Schema.Int),
      query: Schema.String,
      limit: Schema.Int,
      uses: Schema.optionalKey(Schema.Record(Schema.String, Schema.Int)),
      cited: Schema.optionalKey(Schema.Array(Schema.String)),
    },
    success: Schema.Array(SearchHitSchema),
    error: Schema.Union([
      DbUnavailable,
      ReadTooLarge,
      SearchIndexBuilding,
      SearchIndexIncomplete,
      SearchComponentMissing,
    ]),
  }),
  /** Each PDF that has a paper, the annotated ones first and then the newest. Null: this source keeps no PDF text. The store forgets the PDFs that the library no longer has. */
  Rpc.make("LibraryPdfs", {
    success: Schema.NullOr(Schema.Array(LibraryPdfSchema)),
    error: DbUnavailable,
  }),
  /** Gives a PDF its text: that of the record, or without one that of a stored record of the same bytes. Null: the store has no record of these bytes. */
  Rpc.make("KeepPdfText", {
    payload: {
      file: PdfTextFileSchema,
      record: Schema.optionalKey(PdfTextRecordSchema),
    },
    success: Schema.NullOr(FileStampSchema),
    error: DbUnavailable,
  }),
  Rpc.make("PdfTarget", {
    payload: { indexedKey: Schema.String, ...snapshot },
    success: PdfTargetSchema,
    error: ReadError,
  }),
  Rpc.make("PdfTextFacts", {
    payload: { itemID: Schema.Int },
    success: PdfTextFactsSchema,
    error: DbUnavailable,
  }),
  /** The bookmarks in the order of the file, a parent before its children. Empty for a PDF that has none, or that the store does not have. */
  Rpc.make("PdfOutline", {
    payload: { itemID: Schema.Int },
    success: Schema.Array(PdfOutlineEntrySchema),
    error: DbUnavailable,
  }),
  /** Null: the PDF has bookmarks or no text, or the store does not have it yet. */
  Rpc.make("UnoutlinedPdf", {
    payload: { attachmentKey: Schema.String },
    success: Schema.NullOr(UnoutlinedPdfSchema),
    error: DbUnavailable,
  }),
  /** The PDFs that have a paper and a stored text, the newest first. */
  Rpc.make("PdfsWithText", {
    success: Schema.Array(PdfWithTextSchema),
    error: DbUnavailable,
  }),
  /** The page-structure record of a text. Each part is compressed with raw deflate. */
  Rpc.make("PdfRecordParts", {
    payload: { textID: Schema.Int },
    success: Schema.Array(Transferable.Uint8Array),
    error: DbUnavailable,
  }),
  /** Empty for a PDF that the store does not have. */
  Rpc.make("PdfPages", {
    payload: PdfPagesRequestSchema,
    success: Schema.Array(LogicalPageSchema),
    error: DbUnavailable,
  }),
  /** How many papers of the scope have a PDF whose text cites each paper. */
  Rpc.make("CitingPaperCounts", {
    payload: {
      scope: CitationScopeSchema,
      papers: Schema.Array(Schema.String),
    },
    success: CitingPaperCountsSchema,
    error: DbUnavailable,
  }),
  /** The papers that `CitingPaperCounts` counts for one paper, newest first. */
  Rpc.make("CitingPapers", {
    payload: { scope: CitationScopeSchema, paper: Schema.String },
    success: Schema.Array(CitingPaperSchema),
    error: DbUnavailable,
  }),
  /** For each pair, where the first paper cites the second. Null: no PDF of the Libraries shows it. */
  Rpc.make("CitationPlaces", {
    payload: {
      scope: CitationScopeSchema,
      pairs: Schema.Array(CitationPairSchema),
    },
    success: Schema.Array(Schema.NullOr(CitationPlaceSchema)),
    error: DbUnavailable,
  }),
  /** This vault reads no PDFs until the next `LibraryPdfs`. A search then says that it has only the texts of an earlier reading. */
  Rpc.make("StopPdfReading"),
  /** The PDFs of this source with a text to search. The call makes no store. Null: this source keeps no PDF text. */
  Rpc.make("StoredPdfTexts", {
    success: Schema.NullOr(StoredPdfsSchema),
    error: DbUnavailable,
  }),
  /** The disk that the texts of all sources use, 0 with no text. The call makes no store. */
  Rpc.make("PdfTextBytes", {
    success: Schema.Int,
    error: DbUnavailable,
  }),
  /** Deletes the texts of all sources, and gives their disk back. */
  Rpc.make("DeletePdfTexts", {
    error: DbUnavailable,
  }),
  /** Takes the state of the file of each PDF of the last `LibraryPdfs`. A search says that the page index is building while a PDF is unread or unindexed. Null: the texts were deleted or the source changed after that listing. */
  Rpc.make("PdfTextProgress", {
    payload: { pdfs: Schema.Array(PdfFileStateSchema) },
    success: Schema.NullOr(PdfCountsSchema),
    error: DbUnavailable,
  }),
  Rpc.make("DatabaseIdentity", {
    payload: snapshot,
    success: DatabaseIdentitySchema,
    error: ReadError,
  }),
  Rpc.make("SourceIdentity", {
    payload: snapshot,
    success: SourceIdentitySchema,
    error: ReadError,
  }),
  Rpc.make("ItemSnapshot", {
    payload: { ...ItemSnapshotRequestSchema.fields, ...snapshot },
    success: jsonObject<ItemSnapshot>(),
    error: ReadError,
  }),
  Rpc.make("ItemType", {
    payload: { indexedKey: Schema.String, ...snapshot },
    success: Schema.NullOr(
      Schema.Struct({
        libraryID: Schema.Int,
        key: Schema.String,
        itemType: Schema.String,
      }),
    ),
    error: ReadError,
  }),
  Rpc.make("AnnotViewAttachments", {
    payload: {
      libraryID: Schema.Int,
      key: Schema.String,
      standalone: Schema.Boolean,
      ...snapshot,
    },
    success: Schema.mutable(Schema.Array(AnnotViewAttachmentSchema)),
    error: ReadError,
  }),
  Rpc.make("ReaderTargetKeys", {
    payload: {
      attachmentID: Schema.Int,
      selected: Schema.Array(Schema.Int),
      ...snapshot,
    },
    success: Schema.NullOr(ReaderTargetKeysSchema),
    error: ReadError,
  }),
  Rpc.make("AttachmentsAt", {
    payload: { itemID: Schema.Int, ...snapshot },
    success: Schema.Array(AttachmentSchema),
    error: ReadError,
  }),
  Rpc.make("AttachmentSources", {
    payload: {
      attachmentKeys: Schema.Array(Schema.String),
      username: Schema.optionalKey(Schema.NullOr(Schema.String)),
      ...snapshot,
    },
    success: AnnotationSourcesSchema,
    error: ReadError,
  }),
  Rpc.make("ScopeItemIDs", {
    payload: {
      kind: Schema.Literals(["literature-items", "notes"]),
      libraryID: Schema.Int,
      collectionKey: Schema.optionalKey(Schema.String),
      ...snapshot,
    },
    success: Schema.NullOr(Schema.Array(Schema.Int)),
    error: ReadError,
  }),
  Rpc.make("NoteRefs", {
    payload: {
      itemIDs: Schema.Array(Schema.Int),
      ...snapshot,
    },
    success: Schema.Array(
      Schema.Struct({
        itemID: Schema.Int,
        note: Schema.NullOr(ChildNoteSchema),
        trashed: Schema.Boolean,
      }),
    ),
    error: ReadError,
    stream: true,
  }),
  Rpc.make("ChildNoteRefs", {
    payload: {
      itemIDs: Schema.Array(Schema.Int),
      ...snapshot,
    },
    success: Schema.Array(
      Schema.Struct({
        itemID: Schema.Int,
        ref: Schema.NullOr(ItemDisplayRefSchema),
        notes: Schema.Array(ChildNoteSchema),
      }),
    ),
    error: ReadError,
    stream: true,
  }),
  Rpc.make("TagNames", {
    payload: { libraryID: Schema.optionalKey(Schema.Int), ...snapshot },
    success: Schema.Array(Schema.String),
    error: ReadError,
  }),
  Rpc.make("CollectionPaths", {
    payload: { libraryIDs: Schema.Array(Schema.Int), ...snapshot },
    success: Schema.Array(Schema.Array(Schema.String)),
    error: ReadError,
  }),
) {}

export type ZoteroReadsClient = RpcClient.RpcClient<
  RpcGroup.Rpcs<typeof ZoteroReads>,
  RpcClientError.RpcClientError
>;

export type ClientFailure<Client> = {
  readonly [K in keyof Client]: Client[K] extends (...args: never[]) => infer R
    ? Effect.Error<R> | Stream.Error<R>
    : never;
}[keyof Client];
