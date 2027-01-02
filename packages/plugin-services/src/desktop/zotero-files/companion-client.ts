import type { Duration } from "effect";
import { Effect, Schema } from "effect";
import { HttpClientRequest, HttpClientResponse } from "effect/http";

import { ZoteroHttp } from "@zotlit/plugin-kernel/zotero-http.ts";
import {
  PROTOCOL_VERSION,
  PROTOCOL_VERSION_HEADER,
  SOURCE_ID_HEADER,
} from "@zotlit/protocol";
import { localOrigin } from "@zotlit/zotero-api/origin";

import { ZoteroPref } from "#core/zotero-pref/service.ts";

export class CompanionNoAnswer extends Schema.TaggedError<
  CompanionNoAnswer,
  { readonly brand: unique symbol }
>()("CompanionNoAnswer", {
  /**
   * - `unreachable`: Zotero is closed, or its folder is unknown.
   * - `refused`: Zotero has no Companion, or another version, or another folder.
   * - `timed-out`: Zotero can still do the work.
   */
  reason: Schema.Literals(["unreachable", "refused", "timed-out"]),
  cause: Schema.optionalKey(Schema.Defect()),
}) {}

export const companionClient = Effect.gen(function* () {
  const http = yield* ZoteroHttp;
  const pref = yield* ZoteroPref;

  return Effect.fnUntraced(function* <Response>(
    path: string,
    request: {
      readonly body: unknown;
      readonly response: Schema.Decoder<Response>;
      readonly within: Duration.Input;
    },
  ) {
    const { httpPort, sourceId } = yield* pref.current;
    if (httpPort === null || sourceId === null)
      return yield* CompanionNoAnswer.make({ reason: "unreachable" });
    return yield* http
      .execute(
        HttpClientRequest.post(`${localOrigin(httpPort)}${path}`).pipe(
          HttpClientRequest.setHeaders({
            [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION),
            [SOURCE_ID_HEADER]: sourceId,
          }),
          HttpClientRequest.bodyJsonUnsafe(request.body),
        ),
      )
      .pipe(
        Effect.mapError((cause) =>
          CompanionNoAnswer.make({ reason: "unreachable", cause }),
        ),
        Effect.tap(({ status }) =>
          status === 200
            ? Effect.void
            : Effect.logInfo("The Companion refused a request").pipe(
                Effect.annotateLogs({ status }),
                Effect.andThen(CompanionNoAnswer.make({ reason: "refused" })),
              ),
        ),
        Effect.flatMap((response) =>
          HttpClientResponse.schemaBodyJson(request.response)(response).pipe(
            Effect.mapError((cause) =>
              CompanionNoAnswer.make({ reason: "refused", cause }),
            ),
          ),
        ),
        Effect.timeoutOrElse({
          duration: request.within,
          orElse: () => CompanionNoAnswer.make({ reason: "timed-out" }),
        }),
      );
  });
});
