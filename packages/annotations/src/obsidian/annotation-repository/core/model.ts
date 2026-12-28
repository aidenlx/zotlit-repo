import type { AnnotationLock } from "#core/annotation-repository/lock.ts";
import type { UnsentStatus } from "#core/unsent-annotation/delivery.ts";
import type { EditingCapability } from "#obsidian/annotation-repository/capability.ts";
import type { FieldHistoryStep } from "#obsidian/annotation-repository/history.ts";
import type {
  AnnotationTag,
  TextField,
  WriteFailure,
} from "#obsidian/annotation-repository/write.ts";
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
import type {
  LocalApiAnnotation,
  LocalApiFailure,
  LocalApiSource,
} from "@zotlit/plugin-services/obsidian/zotero-local-api/service.ts";

import type { DatabaseRowsError } from "./bridge.ts";

import { lockOf } from "#core/annotation-repository/lock.ts";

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

type ConfirmedWrite =
  | {
      kind: "record";
      record: AnnotationRecord;
      write: "color" | "geometry" | "tags" | TextField;
    }
  | { kind: "created"; record: AnnotationRecord }
  | { kind: "deleted"; annotationKey: string };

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

function sourceServerID(source: AnnotationSource): string | null {
  return source.kind === "zotero-local-api"
    ? source.serverID
    : source.database.serverID;
}

function indexedID(serverID: string, key: string): string {
  return `${serverID}\0${key}`;
}

function sameText(a: string | null, b: string | null): boolean {
  return (a ?? "") === (b ?? "");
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
  indexedID,
  sourceServerID,
  sameText,
  templateTags,
  fromLocalApi,
  databaseAnnotationSource,
  toRecord,
  blockedFailure,
};
export type {
  ConfirmedWrite,
  GroupWrite,
  GroupKind,
  GroupWrites,
  DatabaseAnswer,
};
