import type { Effect } from "effect";
import { Schema } from "effect";

import { Md5 } from "@zotlit/zotero-api";

export { Md5 };

export interface FileIdentity {
  readonly md5: Md5;
  readonly size: number;
}

export class SourceReadFailed extends Schema.TaggedError<
  SourceReadFailed,
  { readonly brand: unique symbol }
>()("SourceReadFailed", {
  reason: Schema.Literals(["offline", "refused", "gone", "changed", "failed"]),
  message: Schema.String,
}) {}

export interface RangedSource extends FileIdentity {
  readonly kind: "ranged";
  /** `offset` and `length` name a range inside the file: `length > 0` and `offset + length <= size`. */
  read(
    offset: number,
    length: number,
  ): Effect.Effect<Uint8Array, SourceReadFailed>;
}

export interface WholeSource extends FileIdentity {
  readonly kind: "whole";
  readonly download: Effect.Effect<Uint8Array, SourceReadFailed>;
}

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
  /** The credential reads the library but not its files. */
  | { readonly kind: "no-file-access" }
  /** The source asked for a pause that still holds. */
  | { readonly kind: "rate-limited" }
  | { readonly kind: "offline" }
  | { readonly kind: "group-library" };

export type AttachmentFileAnswer<
  Reason extends FileUnavailableReason = FileUnavailableReason,
> =
  | {
      readonly kind: "file";
      readonly source: AttachmentSource;
      readonly name: string;
    }
  | { readonly kind: "unavailable"; readonly reason: Reason };
