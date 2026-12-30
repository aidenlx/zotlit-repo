import type { Effect, PlatformError, Stream } from "effect";
import { Context, Schema } from "effect";

import type { TemplateLink } from "@zotlit/db";
import type { DeviceStorageError } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import type { DeferredLoad } from "@zotlit/plugin-kernel/graph-built.ts";
import type {
  VaultError,
  VaultFolderBlockedError,
} from "@zotlit/plugin-kernel/vault-errors.ts";

export type SourceOrigin =
  | "storage"
  | "linked-base"
  | "linked-absolute"
  | "annotation-cache";

declare const APPROVED_SOURCE_BRAND: unique symbol;

export type AttachmentSource =
  | {
      readonly [APPROVED_SOURCE_BRAND]: true;
      approved: true;
      path: string;
      origin: SourceOrigin;
      root: string;
    }
  | BlockedSource;

type SourceBlock = "no-trusted-root" | "outside-trusted-root";

export interface BlockedSource {
  approved: false;
  path: string;
  origin: SourceOrigin;
  reason: SourceBlock;
}

export interface CanonicalRoot {
  declared: string;
  canonical: string;
}

export interface CanonicalRoots {
  storage: CanonicalRoot | null;
  annotationCache: CanonicalRoot | null;
  base: CanonicalRoot | null;
  approved: readonly CanonicalRoot[];
  caseInsensitive: boolean;
}

export interface AttachmentCopyResult {
  copied: number;
  skipped: number;
  missing: number;
}

export interface AttachmentSkipCounts {
  blocked: number;
  refused: number;
}

export interface AttachmentSkipSummary extends AttachmentSkipCounts {
  blockedFolders: readonly string[];
}

export interface ResolveLinkOptions {
  source: AttachmentSource;
  vaultName: string;
}

export interface AttachmentImportResult
  extends AttachmentCopyResult, AttachmentSkipCounts {}

export class AttachmentCopyError extends Schema.TaggedError<
  AttachmentCopyError,
  { readonly brand: unique symbol }
>()("AttachmentCopyError", {
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

export type AttachmentFlushError =
  | PlatformError.PlatformError
  | VaultFolderBlockedError
  | AttachmentCopyError
  | VaultError;

export interface AttachmentImportBatch {
  decide(path: string, origin: SourceOrigin): AttachmentSource;
  resolveLink(opts: ResolveLinkOptions): TemplateLink;
  readonly flush: Effect.Effect<AttachmentImportResult, AttachmentFlushError>;
  readonly discard: Effect.Effect<void>;
}

export interface PrepareOptions {
  folderCache?: Map<string, string>;
}

export class AttachmentImport extends Context.Service<
  AttachmentImport,
  DeferredLoad<readonly string[], DeviceStorageError> & {
    readonly rootsChanges: Stream.Stream<CanonicalRoots>;
    approveFolder(
      folder: string,
    ): Effect.Effect<string | null, DeviceStorageError>;
    revokeFolder(folder: string): Effect.Effect<void, DeviceStorageError>;
    readonly skipped: Stream.Stream<AttachmentSkipSummary>;
    prepare(
      notePath: string,
      options?: PrepareOptions,
    ): Effect.Effect<AttachmentImportBatch, VaultError>;
  }
>()("zotlit/attachment-import/AttachmentImport") {}
