import type { PaperDetailsFailed } from "#kit/paper-details.ts";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { CompanionApi } from "@zotlit/protocol";
import type {
  CompletePaperDetailsResponse,
  UndoPaperDetailsResponse,
} from "@zotlit/protocol";
import { failureFacts, logText } from "@zotlit/shared/log-text";
import { withLogCategory } from "@zotlit/shared/logging";

import { PaperDetails } from "#kit/paper-details.ts";
import { WalCheckpoint } from "#notify/freshness.ts";

const log = withLogCategory("paper-details");

type Answer = CompletePaperDetailsResponse | UndoPaperDetailsResponse;

export const layerPaperDetailsRequests = HttpApiBuilder.group(
  CompanionApi,
  "paperDetails",
  (handlers) =>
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

      const complete = answerWith(details.complete, {
        status: "failed",
        reason: "error",
      });
      const undo = answerWith(details.undo, {
        status: "refused",
        reason: "error",
      });

      return handlers
        .handle("complete", ({ payload }) => complete(payload))
        .handle("undo", ({ payload }) => undo(payload));
    }),
);
