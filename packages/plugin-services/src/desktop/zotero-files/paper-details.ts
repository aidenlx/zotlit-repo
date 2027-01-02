import { Context, Effect, Layer } from "effect";

import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import type {
  CompletePaperDetailsResponse,
  PaperDetailsSource,
  UndoPaperDetailsResponse,
} from "@zotlit/protocol";

import type { CompanionNoAnswer } from "./companion-api-client.ts";
import { companionApiClient } from "./companion-api-client.ts";

const logged = withLogCategory("zotero-paper-details");

/** Zotero can have other files to recognize before this one. */
const COMPLETE_WITHIN = "2 minutes";
const UNDO_WITHIN = "1 minute";

export class ZoteroPaperDetails extends Context.Service<
  ZoteroPaperDetails,
  {
    /** Has Zotero put a PDF or EPUB with no paper under a new paper. */
    readonly complete: (
      attachmentKey: string,
      from: PaperDetailsSource,
    ) => Effect.Effect<CompletePaperDetailsResponse, CompanionNoAnswer>;
    /** Has Zotero erase the paper that `complete` made, and keep the file. */
    readonly undo: (
      attachmentKey: string,
    ) => Effect.Effect<UndoPaperDetailsResponse, CompanionNoAnswer>;
  }
>()("zotlit/zotero-files/ZoteroPaperDetails") {}

export const layerZoteroPaperDetails = Layer.effect(
  ZoteroPaperDetails,
  Effect.gen(function* () {
    const { client, call } = yield* companionApiClient;

    return ZoteroPaperDetails.of({
      complete: Effect.fn("ZoteroPaperDetails.complete")(function* (
        attachmentKey,
        from,
      ) {
        return yield* call(
          client.paperDetails.complete({
            payload: { attachmentKey, from },
          }),
          COMPLETE_WITHIN,
        );
      }, logged),
      undo: Effect.fn("ZoteroPaperDetails.undo")(function* (attachmentKey) {
        return yield* call(
          client.paperDetails.undo({ payload: { attachmentKey } }),
          UNDO_WITHIN,
        );
      }, logged),
    });
  }),
);
