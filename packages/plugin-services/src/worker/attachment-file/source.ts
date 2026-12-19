import { Context, Effect } from "effect";

import type { FileIdentity, SourceReadFailed } from "./verification.ts";
export {
  Md5,
  SourceReadFailed,
  FileCheck,
  collectWhole,
} from "./verification.ts";
export type { FileIdentity } from "./verification.ts";

/**
 * How many bytes of its range a read of a `RangedSource` holds now, counted
 * from the range's start. A source that tells it keeps these bytes after a
 * read fails, until the next read of the same range continues them, and tells
 * 0 when it lets them go.
 */
export class BytesHeld extends Context.Reference<
  (bytes: number) => Effect.Effect<void>
>("zotlit/attachment-file/BytesHeld", {
  defaultValue: () => () => Effect.void,
}) {}

export interface RangedSource extends FileIdentity {
  readonly kind: "ranged";
  /** `offset` and `length` name a range inside the file: `length > 0` and `offset + length <= size`. */
  read(
    offset: number,
    length: number,
    digestOwner?: "assembly",
  ): Effect.Effect<Uint8Array, SourceReadFailed>;
}

export type WholeDownload = <E>(
  write: (bytes: Uint8Array) => Effect.Effect<void, E>,
) => Effect.Effect<void, SourceReadFailed | E>;

export const WHOLE_PIECE_BYTES = 2 * 1024 * 1024;

export interface WholeSource extends FileIdentity {
  readonly kind: "whole";
  readonly download: WholeDownload;
}

/**
 * The whole download of a file whose bytes arrive at once, checked by
 * `bytes`: it hands them on in pieces, each a copy.
 */
export const downloadOfBytes =
  (bytes: Effect.Effect<Uint8Array, SourceReadFailed>): WholeDownload =>
  (write) =>
    Effect.flatMap(bytes, (file) =>
      Effect.gen(function* () {
        for (let start = 0; start < file.byteLength; start += WHOLE_PIECE_BYTES)
          yield* write(file.slice(start, start + WHOLE_PIECE_BYTES));
      }),
    );

export type AttachmentSource = RangedSource | WholeSource;

export type FileUnavailableReason =
  | { readonly kind: "not-in-source" }
  | { readonly kind: "several-files" }
  | {
      readonly kind: "over-size-limit";
      /** `null` when the source did not tell the size. */
      readonly size: number | null;
      readonly limit: number;
    }
  | { readonly kind: "plan-required" }
  | { readonly kind: "no-file-access" }
  | { readonly kind: "rate-limited" }
  | { readonly kind: "offline" }
  | { readonly kind: "group-library" }
  | { readonly kind: "webdav-refused" }
  /** The user's WebDAV server asks for Digest authentication alone. */
  | { readonly kind: "webdav-digest" }
  /** The server sends no part of a file, and the file is over `limit`. */
  | { readonly kind: "no-range"; readonly size: number; readonly limit: number }
  | { readonly kind: "unreadable-zip" }
  /** The source holds a newer file than the one the library names. */
  | { readonly kind: "file-changed" };

export type AttachmentFileAnswer<
  Reason extends FileUnavailableReason = FileUnavailableReason,
> =
  | {
      readonly kind: "file";
      readonly source: AttachmentSource;
      readonly name: string;
    }
  | {
      readonly kind: "unavailable";
      readonly reason: Reason;
      readonly mismatch?: "md5" | "size";
    };
