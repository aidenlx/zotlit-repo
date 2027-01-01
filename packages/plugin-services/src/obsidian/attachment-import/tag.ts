import type {
  ZoteroFileRefusal,
  ZoteroFilesError,
  ZoteroFileSubject,
} from "#core/zotero-files/refusal.ts";
import type { ZoteroFileRecord } from "#obsidian/zotero-files/file-record.ts";
import type { Effect, PlatformError, Stream } from "effect";
import { Context, Schema } from "effect";

import type { TemplateLink } from "@zotlit/db";
import type { DeviceStorageError } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import type { DeferredLoad } from "@zotlit/plugin-kernel/graph-built.ts";
import type {
  VaultError,
  VaultFolderBlockedError,
} from "@zotlit/plugin-kernel/vault-errors.ts";

export type SourceOrigin = "storage" | "linked-base" | "linked-absolute";

export interface CanonicalRoot {
  declared: string;
  canonical: string;
}

export interface CanonicalRoots {
  storage: CanonicalRoot | null;
  base: CanonicalRoot | null;
  approved: readonly CanonicalRoot[];
  caseInsensitive: boolean;
}

export interface NoteImageSource {
  readonly subject: ZoteroFileSubject;
  readonly path: string | null;
  readonly origin: SourceOrigin;
  readonly vaultName: string;
  readonly record: ZoteroFileRecord;
}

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
  link(source: NoteImageSource): TemplateLink;
  /** Gives the new URL for each one in a link whose file Zotero renamed. */
  commit(
    others?: readonly ZoteroFileRefusal[],
  ): Effect.Effect<
    ReadonlyMap<string, string>,
    ZoteroFilesError | AttachmentFlushError
  >;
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
    prepare(
      notePath: string,
      options?: PrepareOptions,
    ): Effect.Effect<AttachmentImportBatch, VaultError>;
  }
>()("zotlit/attachment-import/AttachmentImport") {}
