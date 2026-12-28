import { Layer } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";

/** The add-on scope's fetch runs with the system principal, so no request meets CORS. */
export const layerCompanionHttpClient = FetchHttpClient.layer.pipe(
  Layer.provide(Layer.succeed(HttpClient.TracerPropagationEnabled, false)),
);
