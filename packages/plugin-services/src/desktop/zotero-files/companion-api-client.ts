import type { Duration } from "effect";
import { Effect, Redacted, Schema } from "effect";
import { HttpClient, HttpClientError, HttpClientRequest } from "effect/http";
import { HttpApiClient, HttpApiMiddleware } from "effect/http-api";

import {
  ClientUpdateRequired,
  layerClientVersionClient,
} from "@zotlit/cloud-contract";
import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { ZoteroHttp } from "@zotlit/plugin-kernel/zotero-http.ts";
import {
  COMPANION_TOKEN_PREF,
  CompanionApi,
  CompanionAuth,
} from "@zotlit/protocol";
import { localOrigin } from "@zotlit/zotero-api/origin";

import { CompanionNoAnswer } from "#core/zotero-files/companion-no-answer.ts";
import { ZoteroPref } from "#core/zotero-pref/service.ts";

export const companionNoAnswerOf = (error: unknown): CompanionNoAnswer => {
  if (Schema.is(CompanionNoAnswer)(error)) return error;
  if (Schema.is(ClientUpdateRequired)(error))
    return CompanionNoAnswer.make({ reason: "update-required", cause: error });
  if (
    HttpClientError.isHttpClientError(error) &&
    error.reason._tag === "TransportError"
  )
    return CompanionNoAnswer.make({ reason: "unreachable", cause: error });
  return CompanionNoAnswer.make({ reason: "refused", cause: error });
};

export const companionApiClient = Effect.gen(function* () {
  const http = yield* ZoteroHttp;
  const pref = yield* ZoteroPref;
  const { version } = yield* PluginHost;
  const transport = HttpClient.mapRequestEffect(
    http,
    Effect.fnUntraced(function* (request) {
      const { httpPort } = yield* pref.current;
      if (httpPort === null)
        return yield* CompanionNoAnswer.make({ reason: "unreachable" });
      const stored = yield* pref.get(COMPANION_TOKEN_PREF);
      if (typeof stored !== "string" || stored.length === 0)
        return yield* CompanionNoAnswer.make({ reason: "refused" });
      const token = Redacted.make(stored);
      return request.pipe(
        HttpClientRequest.prependUrl(localOrigin(httpPort)),
        HttpClientRequest.bearerToken(Redacted.value(token)),
      );
    }),
  );
  const client = yield* HttpApiClient.makeWith(CompanionApi, {
    httpClient: transport,
  }).pipe(
    Effect.provide([
      HttpApiMiddleware.layerClient(CompanionAuth, ({ next, request }) =>
        next(request),
      ),
      layerClientVersionClient(version),
    ]),
  );
  const call = <A, E>(
    request: Effect.Effect<A, E>,
    within: Duration.Input,
  ): Effect.Effect<A, CompanionNoAnswer> =>
    request.pipe(
      Effect.mapError((error: E) => companionNoAnswerOf(error)),
      Effect.timeoutOrElse({
        duration: within,
        orElse: () => CompanionNoAnswer.make({ reason: "timed-out" }),
      }),
    );
  return { client, call };
});
