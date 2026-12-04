import { Duration, Effect, Layer } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";

export const REQUEST_DEADLINE = Duration.seconds(30);

export const layerCloudHttpClient = Layer.effect(
  HttpClient.HttpClient,
  Effect.map(HttpClient.HttpClient, (client) =>
    client.pipe(
      HttpClient.tap((response) => response.arrayBuffer),
      HttpClient.timeout(REQUEST_DEADLINE),
    ),
  ),
).pipe(
  Layer.provide(FetchHttpClient.layer),
  Layer.provide([
    Layer.succeed(FetchHttpClient.RequestInit, {
      redirect: "error",
      credentials: "omit",
      cache: "no-store",
    }),
    Layer.succeed(HttpClient.TracerPropagationEnabled, false),
  ]),
);
