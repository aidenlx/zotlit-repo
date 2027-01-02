import { Effect, Layer, Option } from "effect";

import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import type {
  CompletePaperDetailsResponse,
  PaperDetailsSource,
  UndoPaperDetailsResponse,
} from "@zotlit/protocol";

import { companionApiClient } from "./companion-api-client.ts";

import { ZoteroPaperDetails } from "#obsidian/zotero-files/paper-details.ts";

const logged = withLogCategory("zotero-paper-details");

/** Zotero can have other files to recognize before this one. */
const COMPLETE_WITHIN = "2 minutes";
const UNDO_WITHIN = "1 minute";

export const layerZoteroPaperDetails = Layer.effect(
  ZoteroPaperDetails,
  Effect.gen(function* () {
    const { client, call } = yield* companionApiClient;

    return ZoteroPaperDetails.of(
      Option.some({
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
      }),
    );
  }),
);
