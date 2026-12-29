import type { AnnotationLock } from "#core/annotation-repository/lock.ts";
import type {
  TagDraft,
  TextFieldDraft,
} from "#core/annotation-repository/write-state.ts";
import type { UnsentStatus } from "#core/unsent-annotation/delivery.ts";
import type { NewAnnotationKey } from "#core/unsent-annotation/new-key.ts";
import type { EditingCapability } from "#obsidian/annotation-repository/capability.ts";
import type { FieldHistoryStep } from "#obsidian/annotation-repository/history.ts";
import type {
  AnnotationTag,
  ConflictedWrite,
  GeometryEdit,
  GeometryInput,
  MutationState,
  TextField,
  WriteFailure,
  WriteTarget,
} from "#obsidian/annotation-repository/write.ts";
import type { Mutation, QueryKey } from "@tanstack/query-core";
import { DateTime, Effect, Schema } from "effect";

import {
  annotationTypeToName,
  parseAnnotationPosition,
  resolveIndexedKeyLibraryIn,
} from "@zotlit/db";
import type {
  Annotation,
  AnnotationPosition,
  Attachment,
  Library,
  ResolvedAnnotationTypeName,
  TemplateTag,
  ZoteroDatabaseIdentity,
} from "@zotlit/db";
import { tagTypeToName } from "@zotlit/db/domain";
import type { LegacyPortError } from "@zotlit/obsidian-kit/legacy-port.ts";
import type { EffectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import type { QueryClients } from "@zotlit/plugin-services/core/query-client/service.ts";
import type {
  LocalApiAnnotation,
  LocalApiFailure,
  LocalApiSource,
  LocalWrite,
  ZoteroLocalApi,
} from "@zotlit/plugin-services/obsidian/zotero-local-api/service.ts";
import type { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import type { DatabaseRowsError } from "./bridge.ts";

import { lockOf } from "#core/annotation-repository/lock.ts";
import { storedPosition } from "#obsidian/annotation-repository/reconcile.ts";
import {
  annotationTags,
  commentPatch,
  isTextField,
  TEXT_FIELDS,
  textPatch,
} from "#obsidian/annotation-repository/write.ts";

const ANNOTATIONS = "annotations";

export interface DatabaseAnnotationSource {
  kind: "zotero-db";
  database: {
    userID: number | null;
    localUserKey: string | null;
    serverID: string | null;
  };
  libraryID: number;
  libraryRevision: number | null;
}

export type AnnotationSource = DatabaseAnnotationSource | LocalApiSource;

export interface AnnotationRecord {
  key: string;
  formerKeys?: readonly string[];
  type: ResolvedAnnotationTypeName;
  color: string | null;
  comment: string | null;
  text: string | null;
  parentKey: string;
  pageLabel: string | null;
  sortIndex: string;
  tags: readonly string[];
  tagDetails?: readonly AnnotationTag[];
  position: AnnotationPosition;
  version: number | null;
  lock: AnnotationLock | null;
  templateMetadata?: {
    dateAdded: string | null;
    dateModified: string | null;
    authorName: string | null;
    isExternal: boolean | null;
    tags?: readonly Pick<TemplateTag, "name" | "type">[];
  };
}

export const markIdOf = ({
  key,
  formerKeys,
}: Pick<AnnotationRecord, "key" | "formerKeys">): string =>
  formerKeys?.[0] ?? key;

export const keysOf = ({ key, formerKeys = [] }: AnnotationRecord) => [
  key,
  ...formerKeys,
];

export const presentKey = (
  records: readonly AnnotationRecord[],
  key: string,
): string =>
  records.find(({ formerKeys }) => formerKeys?.includes(key))?.key ?? key;

export interface AnnotationList {
  source: AnnotationSource;
  annotations: readonly AnnotationRecord[];
}

export type {
  TextFieldDraft,
  TagDraft,
  AnnotationState,
  ClosedEdit,
} from "#core/annotation-repository/write-state.ts";

interface TextFieldSpec {
  valueOf: (record: AnnotationRecord) => string | null;
  request: (target: WriteTarget, value: string) => LocalWrite;
  propose: (value: string) => ProposedFields;
}

const TEXT_FIELD_SPECS = {
  comment: {
    valueOf: (record) => record.comment,
    request: commentPatch,
    propose: (value) => ({ comment: value === "" ? null : value }),
  },
  text: {
    valueOf: (record) => record.text,
    request: textPatch,
    propose: (value) => ({ text: value === "" ? null : value }),
  },
} satisfies Record<TextField, TextFieldSpec>;

type DraftFields = { [F in TextField]: TextFieldDraft } & { tags: TagDraft };

type DraftField = keyof DraftFields;

const DRAFT_FIELDS: readonly DraftField[] = [...TEXT_FIELDS, "tags"];

type FieldMaps<F extends string, V extends Record<F, unknown>> = {
  [K in F]: Map<string, V[K]>;
};

function fieldMaps<F extends string, V extends Record<F, unknown>>(
  fields: readonly F[],
): FieldMaps<F, V> {
  return Object.fromEntries(
    fields.map((field) => [field, new Map()]),
  ) as FieldMaps<F, V>;
}

export type { UnsentStatus } from "#core/unsent-annotation/delivery.ts";

export class WriteRunFailed extends Schema.TaggedError<
  WriteRunFailed,
  { readonly brand: unique symbol }
>()("WriteRunFailed", { cause: Schema.Defect() }) {}

export class AnnotationLibraryUnresolved extends Schema.TaggedError<
  AnnotationLibraryUnresolved,
  { readonly brand: unique symbol }
>()("AnnotationLibraryUnresolved", { attachmentKey: Schema.String }) {
  override get message(): string {
    return `Cannot resolve the Annotation Library for ${this.attachmentKey}`;
  }
}

export class LocalApiReadFailed extends Schema.TaggedError<
  LocalApiReadFailed,
  { readonly brand: unique symbol }
>()("LocalApiReadFailed", {
  failure: Schema.declare(
    (input: unknown): input is LocalApiFailure =>
      typeof input === "object" && input !== null && "kind" in input,
  ),
}) {
  override get message(): string {
    return `The Zotero Local API answered ${this.failure.kind}`;
  }
}

export type WriteReadError =
  | DatabaseRowsError
  | AnnotationLibraryUnresolved
  | LocalApiReadFailed;

export type CreateOutcome =
  | { kind: "created"; annotationKey: string }
  | { kind: "failed"; failure: WriteFailure };

const UNKNOWN_OUTCOME: MutationState = {
  kind: "failed",
  failure: { kind: "unknown-outcome" },
};

export type AnnotationRepositoryEvent =
  | {
      _tag: "annotations-changed";
      attachmentKey: string;
    }
  | {
      _tag: "excerpt-pixels-changed";
      record: AnnotationRecord;
      source: AnnotationSource;
    }
  | { _tag: "capability-changed" }
  | {
      _tag: "annotation-changed";
      annotationKey: string;
    }
  | {
      _tag: "history-changed";
      attachmentKey: string;
    }
  | {
      _tag: "write-conflict";
      annotationKey: string;
      attachmentKey: string;
      unsent?: UnsentStatus;
    };

export interface AnnotationRepositoryCoreDeps {
  bridge: Pick<EffectBridge, "runSync" | "runPromiseExit">;
  db: Pick<ZoteroReads["Service"], "reads" | "snapshot" | "events" | "refresh">;
  queryClient: Pick<
    QueryClients["Service"],
    "client" | "invalidate" | "keysUnder" | "peek" | "read"
  >;
  localApi: Pick<
    ZoteroLocalApi["Service"],
    | "authorizedSend"
    | "changes"
    | "demandSource"
    | "listAnnotations"
    | "probe"
    | "readAnnotation"
    | "state"
    | "writeStateFor"
  >;
  newKey?: (attachmentKey: string) => NewAnnotationKey;
  persistedExcerpt?: (
    annotation: AnnotationRecord,
    source: AnnotationSource,
  ) => Effect.Effect<string | null, LegacyPortError>;
  publish: (event: AnnotationRepositoryEvent) => void;
}

interface DraftedAnnotation {
  serverID: string;
  lastKnown: AnnotationRecord;
  state: "in-zotero" | "deleted" | "keeping";
}

const DELETED_IN_ZOTERO: UnsentStatus = {
  kind: "deleted-in-zotero",
  onlyCopy: true,
  mayHaveArrived: false,
};

interface HeldAnnotation {
  queryKey: QueryKey;
  attachmentKey: string;
  record: AnnotationRecord;
}

type WriteAttempt =
  | { write: Exclude<ConflictedWrite, "geometry">; attempted: string | null }
  | { write: "geometry"; attempted: GeometryEdit; input: GeometryInput }
  | { write: "tags"; session?: true };

type OutcomeWrite = WriteAttempt["write"];

type ConfirmedWrite =
  | {
      kind: "record";
      record: AnnotationRecord;
      write: "color" | "geometry" | "tags" | TextField;
    }
  | { kind: "created"; record: AnnotationRecord }
  | { kind: "deleted"; annotationKey: string };

type AnnotationConfirmation =
  | ConfirmedWrite
  | { kind: "observed"; record: AnnotationRecord };

interface GroupWrite {
  attachmentKey: string;
  before: AnnotationRecord;
  applied: ConfirmedWrite;
}

type GroupKind = Extract<FieldHistoryStep["kind"], "existence" | "color">;

interface GroupWrites {
  kind: GroupKind;
  writes: GroupWrite[];
}

type ProposedFields = Partial<
  Pick<
    AnnotationRecord,
    | "color"
    | "comment"
    | "tags"
    | "tagDetails"
    | "position"
    | "sortIndex"
    | "text"
  >
>;

interface PendingProposal {
  annotationKey: string;
  attachmentKey: string;
  serverID: string | null;
  fields: ProposedFields;
}

type AnnotationMutation = Mutation<
  MutationState,
  Error,
  PendingProposal | null
>;

function sourceServerID(source: AnnotationSource): string | null {
  return source.kind === "zotero-local-api"
    ? source.serverID
    : source.database.serverID;
}

function indexedID(serverID: string, key: string): string {
  return `${serverID}\0${key}`;
}

function proposedText(
  field: TextField,
  mutation: AnnotationMutation,
): string | null {
  return mutation.state.variables?.fields[field] ?? null;
}

function sameText(a: string | null, b: string | null): boolean {
  return (a ?? "") === (b ?? "");
}

function freshValueOf(
  record: AnnotationRecord,
  write: ConflictedWrite | "tags",
): string | null {
  if (isTextField(write)) return record[write];
  switch (write) {
    case "color":
      return record.color;
    case "delete":
      return null;
    case "geometry":
      return JSON.stringify([storedPosition(record.position), record.text]);
    case "tags":
      return JSON.stringify(annotationTags(record));
  }
}

function proposedTags(tags: readonly AnnotationTag[]): ProposedFields {
  return { tags: tags.map(({ name }) => name), tagDetails: tags };
}

interface DatabaseAnswer {
  readonly found: {
    readonly attachment: Attachment | null;
    readonly annotations: readonly Annotation[];
    readonly accountUserID: number | null;
  };
  readonly libraries: readonly Library[];
  readonly database: ZoteroDatabaseIdentity;
}

function templateTags(tags: readonly AnnotationTag[] | undefined) {
  return tags?.map(({ name, type }) => ({ name, type: tagTypeToName(type) }));
}

function fromLocalApi({
  key,
  type,
  color,
  comment,
  text,
  parentKey,
  pageLabel,
  sortIndex,
  tags,
  position,
  version,
  dateAdded,
  dateModified,
  authorName,
  isExternal,
  tagDetails,
}: LocalApiAnnotation): AnnotationRecord {
  return {
    key,
    type,
    color,
    comment,
    text,
    parentKey,
    pageLabel,
    sortIndex,
    tags,
    tagDetails,
    position,
    version,
    lock: null,
    templateMetadata: {
      dateAdded,
      dateModified: dateModified ?? null,
      authorName: authorName ?? null,
      isExternal: isExternal ?? null,
      tags: templateTags(tagDetails),
    },
  };
}

function databaseAnnotationSource(
  attachmentKey: string,
  libraries: readonly Library[],
  database: ZoteroDatabaseIdentity,
): Effect.Effect<DatabaseAnnotationSource, AnnotationLibraryUnresolved> {
  const target = resolveIndexedKeyLibraryIn(libraries, attachmentKey);
  if (!target) return AnnotationLibraryUnresolved.make({ attachmentKey });
  const library = libraries.find(
    ({ libraryID }) => libraryID === target.libraryID,
  );
  return Effect.succeed({
    kind: "zotero-db",
    database,
    libraryID: target.libraryID,
    libraryRevision: library?.clientVersion ?? null,
  });
}

function toRecord(
  annotation: Annotation,
  {
    attachmentKey,
    contentType,
    userID,
  }: { attachmentKey: string; contentType: string; userID: number | null },
): AnnotationRecord {
  return {
    key: annotation.indexedKey,
    type: annotationTypeToName(annotation.type),
    color: annotation.color,
    comment: annotation.comment,
    text: annotation.text,
    parentKey: attachmentKey,
    pageLabel: annotation.pageLabel,
    sortIndex: annotation.sortIndex,
    tags: annotation.tags,
    tagDetails: annotation.tagDetails,
    position: parseAnnotationPosition(annotation.position, contentType),
    version: annotation.version,
    lock: lockOf(annotation, userID),
    templateMetadata: {
      dateAdded: annotation.dateAdded.toString(),
      dateModified: annotation.dateModified.toString(),
      authorName: annotation.authorName,
      isExternal: annotation.isExternal,
      tags: templateTags(annotation.tagDetails),
    },
  };
}

const blockedFailure = Effect.fnUntraced(function* (
  capability: EditingCapability,
): Effect.fn.Return<WriteFailure | null> {
  switch (capability.kind) {
    case "writable":
      return null;
    case "authorization-required":
    case "authorizing":
      return { kind: "unauthorized" };
    case "cooldown": {
      const now = yield* DateTime.now;
      return {
        kind: "cooldown",
        retryAfter: DateTime.distance(now, capability.retryAfter),
      };
    }
    case "read-only":
      if (
        capability.reason === "probing" ||
        capability.reason === "zotero-unavailable"
      )
        return { kind: "unreachable" };
      if (capability.reason === "invalid-response")
        return {
          kind: "invalid-response",
          issue: "Zotero response unavailable",
        };
      if (capability.reason === "group-read-only")
        return { kind: "library-read-only" };
      return { kind: capability.reason };
  }
});

export {
  ANNOTATIONS,
  DELETED_IN_ZOTERO,
  UNKNOWN_OUTCOME,
  TEXT_FIELD_SPECS,
  DRAFT_FIELDS,
  fieldMaps,
  indexedID,
  sourceServerID,
  proposedText,
  sameText,
  freshValueOf,
  proposedTags,
  templateTags,
  fromLocalApi,
  databaseAnnotationSource,
  toRecord,
  blockedFailure,
};
export type {
  DraftFields,
  DraftField,
  DraftedAnnotation,
  HeldAnnotation,
  WriteAttempt,
  OutcomeWrite,
  ConfirmedWrite,
  AnnotationConfirmation,
  GroupWrite,
  GroupKind,
  GroupWrites,
  ProposedFields,
  PendingProposal,
  AnnotationMutation,
  DatabaseAnswer,
};
