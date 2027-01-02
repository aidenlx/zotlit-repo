import { Effect, Layer, Option } from "effect";

import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import {
  COMPLETE_PAPER_DETAILS_PATH,
  completePaperDetailsResponseSchema,
  UNDO_PAPER_DETAILS_PATH,
  undoPaperDetailsResponseSchema,
} from "@zotlit/protocol";
import type {
  CompletePaperDetailsRequest,
  UndoPaperDetailsRequest,
} from "@zotlit/protocol";

import { companionClient } from "./companion-client.ts";

import { ZoteroPaperDetails } from "#obsidian/zotero-files/paper-details.ts";

const logged = withLogCategory("zotero-paper-details");

/** Zotero can have other files to recognize before this one. */
const COMPLETE_WITHIN = "2 minutes";
const UNDO_WITHIN = "1 minute";

export const layerZoteroPaperDetails = Layer.effect(
  ZoteroPaperDetails,
  Effect.gen(function* () {
    const ask = yield* companionClient;

    return ZoteroPaperDetails.of(
      Option.some({
        complete: Effect.fn("ZoteroPaperDetails.complete")(function* (
          attachmentKey,
          from,
        ) {
          const body: CompletePaperDetailsRequest = { attachmentKey, from };
          return yield* ask(COMPLETE_PAPER_DETAILS_PATH, {
            body,
            response: completePaperDetailsResponseSchema,
            within: COMPLETE_WITHIN,
          });
        }, logged),
        undo: Effect.fn("ZoteroPaperDetails.undo")(function* (attachmentKey) {
          const body: UndoPaperDetailsRequest = { attachmentKey };
          return yield* ask(UNDO_PAPER_DETAILS_PATH, {
            body,
            response: undoPaperDetailsResponseSchema,
            within: UNDO_WITHIN,
          });
        }, logged),
      }),
    );
  }),
);
