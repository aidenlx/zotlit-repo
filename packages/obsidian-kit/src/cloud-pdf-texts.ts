import type { Effect, Option, Stream } from "effect";
import { Context, Schema } from "effect";

export const CloudTextProblem = Schema.Literals([
  /** ZotLit Cloud ended the sync that the call belongs to, and deleted its texts. */
  "off",
  "busy",
  "not-in-copy",
  "not-kept",
  "version",
  "no-plan",
  "no-zotero",
  "library-too-large",
  "too-many",
  "unavailable",
  "offline",
  "signed-out",
  "failed",
]);
export type CloudTextProblem = typeof CloudTextProblem.Type;

export class CloudTextRefused extends Schema.TaggedError<
  CloudTextRefused,
  { readonly brand: unique symbol }
>()("CloudTextRefused", {
  problem: CloudTextProblem,
  retryAt: Schema.optionalKey(Schema.Finite),
}) {}

export interface PdfInCloud {
  readonly library: { readonly type: "user" | "group"; readonly id: number };
  readonly key: string;
}

export interface PdfTextCall {
  readonly syncId: string;
  readonly recordVersion: number;
}

export interface PdfTextOfFile {
  readonly md5: string;
  readonly pageCount: number;
  readonly textPages: number;
  readonly pdfs: readonly [PdfInCloud, ...PdfInCloud[]];
  readonly parts: readonly Uint8Array<ArrayBuffer>[];
}

export interface CloudPdfTextCalls {
  readonly signedIn: Effect.Effect<boolean>;
  readonly signedInChanges: Stream.Stream<boolean>;
  /** The ID of the running sync, or null. */
  readonly running: Effect.Effect<string | null, CloudTextRefused>;
  /** Gives the ID of the sync. One that runs goes on. */
  readonly start: Effect.Effect<string, CloudTextRefused>;
  /** Ends the sync, and deletes each text in ZotLit Cloud. */
  readonly remove: Effect.Effect<void, CloudTextRefused>;
  check<Pdf extends PdfInCloud & { readonly md5: string }>(
    call: PdfTextCall,
    pdfs: readonly Pdf[],
  ): Effect.Effect<
    { readonly missing: readonly Pdf[]; readonly notInCopy: readonly Pdf[] },
    CloudTextRefused
  >;
  upload(
    call: PdfTextCall,
    text: PdfTextOfFile,
  ): Effect.Effect<void, CloudTextRefused>;
  /** Asks ZotLit Cloud to copy the changes of the Zotero library. */
  readonly copyLibrary: Effect.Effect<void, CloudTextRefused>;
}

/** None: this build has no ZotLit Cloud. */
export class CloudPdfTexts extends Context.Service<
  CloudPdfTexts,
  Option.Option<CloudPdfTextCalls>
>()("zotlit/account/CloudPdfTexts") {}
