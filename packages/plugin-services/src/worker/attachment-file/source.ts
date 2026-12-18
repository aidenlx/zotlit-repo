import { md5 } from "@noble/hashes/legacy.js";
import { Context, Effect, Schema } from "effect";
import { Hex } from "effect/encoding";

import { Md5 } from "@zotlit/zotero-api";

import type { PartId } from "./layout.ts";

export { Md5 };

export interface FileIdentity {
  readonly md5: Md5;
  readonly size: number;
}

const Rejected = Schema.TaggedStruct("Rejected", {
  reason: Schema.Literals(["size", "digest", "md5", "range-end"]),
});
export const FileCheck = Schema.Union([
  Schema.TaggedStruct("Verified", {}),
  Rejected,
  Schema.TaggedStruct("Missing", {}),
]);
export type FileCheck = typeof FileCheck.Type;
export const VERIFIED = { _tag: "Verified" } as const;
export const MISSING = { _tag: "Missing" } as const;
export const rejected = (
  reason: typeof Rejected.Type.reason,
): typeof Rejected.Type => ({ _tag: "Rejected", reason });

export const checkDigest = (digest: string, current: Md5 | null) =>
  current === null ? MISSING : digest === current ? VERIFIED : rejected("md5");

export class SourceReadFailed extends Schema.TaggedError<
  SourceReadFailed,
  { readonly brand: unique symbol }
>()("SourceReadFailed", {
  reason: Schema.Literals([
    "offline",
    "refused",
    "gone",
    "changed",
    "unreadable",
    "failed",
    "stalled",
  ]),
  message: Schema.String,
  rejection: Schema.optionalKey(Rejected),
}) {
  get digestMismatch() {
    return this.rejection !== undefined;
  }
}

export const requireVerified = (check: Exclude<FileCheck, typeof MISSING>) =>
  check._tag === "Verified"
    ? Effect.void
    : Effect.fail(
        SourceReadFailed.make({
          reason: "changed",
          rejection: check,
          message:
            check.reason === "range-end"
              ? "The PDF range does not match the requested interval."
              : check.reason === "size"
                ? "The PDF does not match its declared size."
                : "The PDF does not match its MD5.",
        }),
      );

export type VerifiedBytes<T extends Uint8Array | PartId = Uint8Array> = T & {
  readonly verifiedBytes: unique symbol;
};

export function fileDigest(file: FileIdentity) {
  const hash = md5.create();
  let length = 0;
  return {
    update(bytes: Uint8Array) {
      hash.update(bytes);
      length += bytes.byteLength;
    },
    finish() {
      if (length !== file.size) return rejected("size");
      return Hex.encode(hash.digest()) === file.md5
        ? VERIFIED
        : rejected("digest");
    },
  };
}

export function verifyBytes(file: FileIdentity, bytes: Uint8Array) {
  const digest = fileDigest(file);
  digest.update(bytes);
  return Effect.as(requireVerified(digest.finish()), bytes as VerifiedBytes);
}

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
  readonly onInvalidated?: (onFileRejected: () => void) => () => void;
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

export function stageDownload<E>(
  source: WholeSource,
  part: PartId,
  stage: (
    part: PartId,
    offset: number,
    bytes: Uint8Array,
  ) => Effect.Effect<void, E>,
): Effect.Effect<VerifiedBytes<PartId>, SourceReadFailed | E> {
  return Effect.suspend(() => {
    const digest = fileDigest(source);
    let offset = 0;
    return source
      .download((bytes) => {
        digest.update(bytes);
        const write = stage(part, offset, bytes);
        offset += bytes.byteLength;
        return write;
      })
      .pipe(
        Effect.flatMap(() => requireVerified(digest.finish())),
        Effect.as(part as VerifiedBytes<PartId>),
      );
  });
}

/** The bytes of a whole source in memory: for a file that its size allows to hold whole. */
export const collectWhole = (
  source: WholeSource,
): Effect.Effect<VerifiedBytes, SourceReadFailed> =>
  Effect.suspend(() => {
    const file = new Uint8Array(source.size);
    let at = 0;
    return source
      .download((bytes) =>
        Effect.suspend(() => {
          if (at + bytes.byteLength > file.length)
            return requireVerified(rejected("size"));
          file.set(bytes, at);
          at += bytes.byteLength;
          return Effect.void;
        }),
      )
      .pipe(Effect.flatMap(() => verifyBytes(source, file.subarray(0, at))));
  });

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
  | { readonly kind: "unavailable"; readonly reason: Reason };
