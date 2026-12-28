import type { Effect, Option, Stream } from "effect";
import { Context, Schema } from "effect";

import type { CloudPages } from "@zotlit/item-query/cloud-pages";

export const CloudTextProblem = Schema.Literals([
  "sync-ended",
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

export type LibraryCopyStatus =
  | "not_connected"
  | "refused"
  | "none"
  | "reset"
  | "syncing"
  | "ready"
  | "failed"
  | "unknown";

export interface CloudPdfTextCalls {
  readonly signedIn: Effect.Effect<boolean>;
  readonly signedInChanges: Stream.Stream<boolean>;
  readonly accountId: Effect.Effect<string, CloudTextRefused>;
  readonly runningSyncId: Effect.Effect<string | null, CloudTextRefused>;
  readonly startOrJoin: Effect.Effect<string, CloudTextRefused>;
  readonly removeTexts: Effect.Effect<void, CloudTextRefused>;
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
  readonly zoteroConnected: Effect.Effect<boolean, CloudTextRefused>;
  searchPages(words: string): Effect.Effect<CloudPages, CloudTextRefused>;
  readonly libraryCopy: Effect.Effect<LibraryCopyStatus, CloudTextRefused>;
  readonly copyLibrary: Effect.Effect<LibraryCopyStatus, CloudTextRefused>;
}

export class CloudPdfTexts extends Context.Service<
  CloudPdfTexts,
  Option.Option<CloudPdfTextCalls>
>()("zotlit/account/CloudPdfTexts") {}
