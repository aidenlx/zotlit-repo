import type { PaperDetailsFailed } from "#kit/paper-details.ts";
import { Effect, Layer } from "effect";

import {
  COMPLETE_PAPER_DETAILS_PATH,
  completePaperDetailsRequestSchema,
  completePaperDetailsResponseSchema,
  UNDO_PAPER_DETAILS_PATH,
  undoPaperDetailsRequestSchema,
  undoPaperDetailsResponseSchema,
} from "@zotlit/protocol";
import type {
  CompletePaperDetailsResponse,
  UndoPaperDetailsResponse,
} from "@zotlit/protocol";
import { failureFacts, logText } from "@zotlit/shared/log-text";
import { withLogCategory } from "@zotlit/shared/logging";

import { serveObsidian } from "./serve.ts";

import { PaperDetails } from "#kit/paper-details.ts";
import { WalCheckpoint } from "#notify/freshness.ts";

const log = withLogCategory("paper-details");

type Answer = CompletePaperDetailsResponse | UndoPaperDetailsResponse;

export const layerPaperDetailsRequests = Layer.effectDiscard(
  Effect.gen(function* () {
    const details = yield* PaperDetails;
    const wal = yield* WalCheckpoint;

    const answerWith = <
      Request extends { readonly attachmentKey: string },
      Response extends Answer,
    >(
      work: (request: Request) => Effect.Effect<Response, PaperDetailsFailed>,
      whenFailed: Response,
    ) =>
      Effect.fnUntraced(function* (request: Request) {
        const answer = yield* work(request).pipe(
          Effect.catchTag("PaperDetailsFailed", ({ cause }) =>
            Effect.logWarning(
              "Zotero could not change the paper of a file",
            ).pipe(
              Effect.annotateLogs({ ...failureFacts(cause) }),
              Effect.as(whenFailed),
            ),
          ),
        );
        yield* wal.writeChanges;
        yield* Effect.logInfo(
          "Answered a request for the paper of a file",
        ).pipe(
          Effect.annotateLogs({
            key: logText("key", request.attachmentKey),
            status: answer.status,
            ...("reason" in answer && { reason: answer.reason }),
          }),
        );
        return answer;
      }, log);

    yield* serveObsidian(COMPLETE_PAPER_DETAILS_PATH, {
      request: completePaperDetailsRequestSchema,
      response: completePaperDetailsResponseSchema,
      answer: answerWith(details.complete, {
        status: "failed",
        reason: "error",
      }),
    });
    yield* serveObsidian(UNDO_PAPER_DETAILS_PATH, {
      request: undoPaperDetailsRequestSchema,
      response: undoPaperDetailsResponseSchema,
      answer: answerWith(details.undo, { status: "refused", reason: "error" }),
    });
  }),
);
