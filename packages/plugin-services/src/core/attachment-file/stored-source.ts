import type {
  FileIdentity,
  RangedSource,
  SourceReadFailed,
} from "#worker/attachment-file/source.ts";
import type {
  AttachmentStore,
  ByteRange,
  PresenceMap,
} from "#worker/attachment-file/store.ts";
import type { Effect } from "effect";

/**
 * The file that a store-backed source reads: the store answers the ranges it
 * holds, and `network` answers the rest.
 *
 * - Presence is the byte ranges of the store's `PresenceMap`, as written.
 *   pdf.js asks for whole 64 KiB chunks and merges the chunks that touch, so
 *   the ranges stay on that grid with no widening of a fetch.
 * - A read asks the network for the parts that are neither present nor in
 *   flight. A part that another read is fetching waits for that one request.
 * - Fetched bytes reach the read before the store. A failed write leaves the
 *   range missing, so a later read asks for it again.
 * - Each read returns a new buffer, because pdf.js takes ownership of it.
 * - Nothing is fetched that no read asked for.
 */
export interface StoreBackedSourceOptions {
  readonly store: AttachmentStore["Service"];
  readonly file: FileIdentity;
  /** What `store.open` answered for `file`. */
  readonly presence: PresenceMap;
  /**
   * The network source of `file`, asked for at the first read that needs it
   * and again after it fails.
   */
  readonly network: Effect.Effect<RangedSource, SourceReadFailed>;
}

/** One part of a read, in file order, with where its bytes come from. */
export type ReadSegment<Pending> =
  | { readonly from: "store"; readonly range: ByteRange }
  | {
      readonly from: "pending";
      readonly range: ByteRange;
      readonly pending: Pending;
    }
  | { readonly from: "network"; readonly range: ByteRange };
