import { Duration, Effect, Layer } from "effect";
import type { HttpClientRequest } from "effect/http";
import { FetchHttpClient, HttpClient } from "effect/http";

import { CLOUD_REQUEST_DEADLINE_MS } from "@zotlit/shared/cloud-request";

export const REQUEST_DEADLINE = Duration.millis(CLOUD_REQUEST_DEADLINE_MS);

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
      HttpClient.timeout(REQUEST_DEADLINE),
    ),
  ),
).pipe(
  Layer.provide(FetchHttpClient.layer),
  Layer.provide(Layer.succeed(HttpClient.TracerPropagationEnabled, false)),
);
