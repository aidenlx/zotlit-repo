import type {
  AttachmentFileAnswer,
  FileUnavailableReason,
  RangedSource,
  SourceReadFailed,
} from "#worker/attachment-file/source.ts";
import type { Cause, Effect } from "effect";
import { Option, Schema } from "effect";

/**
 * Where Zotero syncs the attachment files of My Library, in the order the
 * setting lists them.
 */
export const FILE_SYNC_SOURCES = [
  "zotero-storage",
  "zotlit-cloud",
  "webdav",
] as const;
export type FileSyncSourceId = (typeof FILE_SYNC_SOURCES)[number];

/**
 * The source of My Library while no choice is stored. ZotLit Cloud stays the
 * default while it is the only source a build offers, so a reader who opens
 * files from it keeps doing so with no choice made.
 */
export const DEFAULT_FILE_SYNC_SOURCE: FileSyncSourceId = "zotlit-cloud";

/**
 * The stored choice is a device key of the vault, as the library source and
 * the name of the API key's secret are: what a source needs, a sign-in or a
 * secret in Obsidian's keychain, is set up on each device.
 */
export const FILE_SYNC_SOURCE_KEY = "zotlit-file-sync-source";

const decodeChoice = Schema.decodeUnknownOption(
  Schema.Literals(FILE_SYNC_SOURCES),
);

/** The choice that a device key holds; any other value is no choice. */
export function fileSyncChoiceOf(raw: unknown): FileSyncSourceId | null {
  return Option.getOrNull(decodeChoice(raw));
}

export type LibraryKind = "my-library" | "group";

/** What the user does before a source reads for them. */
export type SourceNeed = { readonly kind: "signed-out" };

/** Why a source has no file to read for one attachment. */
export type SourceReason = Extract<
  FileUnavailableReason,
  {
    readonly kind:
      | "not-in-source"
      | "several-files"
      | "plan-required"
      | "offline";
  }
>;

interface SourceOf<Need> {
  readonly id: FileSyncSourceId;
  /** `null` when this user can read from the source now. */
  readonly need: Effect.Effect<Need | null>;
  /** The file of one attachment, or why the source has none. */
  locate(
    attachmentKey: string,
  ): Effect.Effect<AttachmentFileAnswer<SourceReason>, Cause.YieldableError>;
}

/** A source that reads parts of a file when the Reader asks for them. */
export interface RangedFileSyncSource<
  Need = SourceNeed,
> extends SourceOf<Need> {
  readonly shape: "ranged";
  /**
   * The file that the source holds now, or why a read fails: the network of
   * a stored file, asked for only when a read needs a part the store lacks.
   */
  network(attachmentKey: string): Effect.Effect<RangedSource, SourceReadFailed>;
}

/** A source that downloads a whole file before the Reader shows it. */
export interface WholeFileSyncSource<Need = SourceNeed> extends SourceOf<Need> {
  readonly shape: "whole";
}

/** A source that this build can offer, built and registered by its own code. */
export type FileSyncSource<Need = SourceNeed> =
  | RangedFileSyncSource<Need>
  | WholeFileSyncSource<Need>;

/**
 * Which source reads the attachments of a library. `fellBackFrom` names a
 * stored choice that this build cannot offer, in place of which the default
 * reads. `unregistered` names the source of the library when this build
 * cannot offer it; `no-source`: this build offers none.
 */
export type SourceResolution<S extends { readonly id: FileSyncSourceId }> =
  | {
      readonly kind: "source";
      readonly source: S;
      readonly fellBackFrom: FileSyncSourceId | null;
    }
  | { readonly kind: "unregistered"; readonly source: FileSyncSourceId }
  | { readonly kind: "no-source" };

/**
 * The source that reads the attachments of a library, from the sources that
 * this build offers. A group library reads from Zotero storage, as Zotero
 * syncs it. My Library reads from the stored choice, or from the default when
 * none is stored or the build cannot offer the stored one.
 */
export function resolveFileSource<S extends { readonly id: FileSyncSourceId }>(
  library: LibraryKind,
  stored: FileSyncSourceId | null,
  offered: readonly S[],
): SourceResolution<S> {
  if (offered.length === 0) return { kind: "no-source" };
  const find = (id: FileSyncSourceId) =>
    offered.find((source) => source.id === id);
  const wanted =
    library === "group"
      ? "zotero-storage"
      : (stored ?? DEFAULT_FILE_SYNC_SOURCE);
  const chosen = find(wanted);
  if (chosen !== undefined)
    return { kind: "source", source: chosen, fellBackFrom: null };
  const fallback =
    library === "group" ? undefined : find(DEFAULT_FILE_SYNC_SOURCE);
  return fallback === undefined
    ? { kind: "unregistered", source: wanted }
    : { kind: "source", source: fallback, fellBackFrom: wanted };
}
