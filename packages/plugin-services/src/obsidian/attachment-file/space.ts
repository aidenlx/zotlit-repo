import type {
  Eviction,
  StoreFailed,
  StoreUsage,
} from "#worker/attachment-file/store.ts";
import type { Effect, Stream } from "effect";
import { Context, Option, Schema } from "effect";

/**
 * The space that files which are not kept may use on this device, in bytes.
 * Sizes are decimal, as the plugin shows them: 1 GB is 10^9 bytes.
 */
export const SPACE_LIMITS = [1e9, 2e9, 5e9, 10e9] as const;
export type SpaceLimit = (typeof SPACE_LIMITS)[number];
export const DEFAULT_SPACE_LIMIT: SpaceLimit = 2e9;

/**
 * The limit is a device key of the vault, as the kept set is: Obsidian Sync
 * carries it to no other device, whose space differs.
 */
export const SPACE_LIMIT_KEY = "zotlit-attachment-space-limit";

const decodeLimit = Schema.decodeUnknownOption(Schema.Literals(SPACE_LIMITS));

/** The limit that a device key holds; any other value is the default. */
export function spaceLimitOf(raw: unknown): SpaceLimit {
  return Option.getOrElse(decodeLimit(raw), () => DEFAULT_SPACE_LIMIT);
}

/** What the storage rows show. `unavailable`: the store failed. */
export type SpaceView =
  | { readonly kind: "reading" }
  | { readonly kind: "read"; readonly usage: StoreUsage }
  | { readonly kind: "unavailable"; readonly failure: StoreFailed };

export interface AttachmentSpaceShape {
  readonly limit: Effect.Effect<SpaceLimit>;
  /** Saves the limit and evicts down to it. */
  setLimit(limit: SpaceLimit): Effect.Effect<void>;
  readonly view: Effect.Effect<SpaceView>;
  readonly changes: Stream.Stream<SpaceView>;
  /** Reads the space in use into the view. */
  readonly refresh: Effect.Effect<void>;
  /**
   * Removes the least recently opened files that are not kept and not open
   * until the files that are not kept fit the limit. Run after each open; a
   * failure is logged and shows in the view.
   */
  readonly evict: Effect.Effect<void>;
  /** Evicts with a limit of zero: every file that is not kept and not open. */
  readonly clear: Effect.Effect<Eviction, StoreFailed>;
}

/** The storage of attachment files; `None` in a build with no ZotLit Cloud. */
export class AttachmentSpace extends Context.Service<
  AttachmentSpace,
  Option.Option<AttachmentSpaceShape>
>()("zotlit/attachment-file/AttachmentSpace") {}
