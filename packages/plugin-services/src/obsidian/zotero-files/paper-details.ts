import type { CompanionNoAnswer } from "#core/zotero-files/companion-no-answer.ts";
import type { Effect, Option } from "effect";
import { Context } from "effect";

import type {
  CompletePaperDetailsResponse,
  PaperDetailsSource,
  UndoPaperDetailsResponse,
} from "@zotlit/protocol";

/** `None`: this host has no Zotero beside it. */
export class ZoteroPaperDetails extends Context.Service<
  ZoteroPaperDetails,
  Option.Option<{
    /** Has Zotero put a PDF or EPUB with no paper under a new paper. */
    readonly complete: (
      attachmentKey: string,
      from: PaperDetailsSource,
    ) => Effect.Effect<CompletePaperDetailsResponse, CompanionNoAnswer>;
    /** Has Zotero erase the paper that `complete` made, and keep the file. */
    readonly undo: (
      attachmentKey: string,
    ) => Effect.Effect<UndoPaperDetailsResponse, CompanionNoAnswer>;
  }>
>()("zotlit/zotero-files/ZoteroPaperDetails") {}
