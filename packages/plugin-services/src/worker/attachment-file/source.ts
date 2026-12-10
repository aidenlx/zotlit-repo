import type { Effect } from "effect";
import { Schema } from "effect";

export const Md5 = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{32}$/u),
).pipe(Schema.brand("Md5"));
export type Md5 = typeof Md5.Type;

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
      readonly size: number;
      readonly limit: number;
    }
  | { readonly kind: "plan-required" }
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
