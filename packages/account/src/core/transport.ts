import { Context, Duration, Effect, Layer } from "effect";
import type { HttpClientRequest } from "effect/http";
import { FetchHttpClient, HttpClient, HttpClientError } from "effect/http";

import { CLOUD_REQUEST_DEADLINE_MS } from "@zotlit/shared/cloud-request";

export const REQUEST_DEADLINE = Duration.millis(CLOUD_REQUEST_DEADLINE_MS);

/** ZotLit Cloud gives a deletion of the texts 60 s, and an upload has up to 8 MiB. */
export const PDF_TEXT_DEADLINE = Duration.seconds(90);

export const RequestDeadline = Context.Reference<Duration.Duration>(
  "zotlit/account/RequestDeadline",
  { defaultValue: () => REQUEST_DEADLINE },
);

const fetchInit = (
  request: HttpClientRequest.HttpClientRequest,
): RequestInit => ({
  redirect: "error",
  credentials: "omit",
  cache: request.headers.authorization === undefined ? "no-store" : "default",
});

export const layerCloudHttpClient = Layer.effect(
  HttpClient.HttpClient,
  Effect.map(HttpClient.HttpClient, (client) =>
    client.pipe(
      HttpClient.transform((response, request) =>
        Effect.provideService(
          response,
          FetchHttpClient.RequestInit,
          fetchInit(request),
        ),
      ),
      HttpClient.tap((response) => response.arrayBuffer),
      HttpClient.transform((response, request) =>
        Effect.flatMap(RequestDeadline, (deadline) =>
          Effect.timeoutOrElse(response, {
            duration: deadline,
            orElse: () =>
              Effect.fail(
                new HttpClientError.HttpClientError({
                  reason: new HttpClientError.TransportError({ request }),
                }),
              ),
          }),
        ),
      ),
    ),
  ),
).pipe(
  Layer.provide(FetchHttpClient.layer),
  Layer.provide(Layer.succeed(HttpClient.TracerPropagationEnabled, false)),
);
