import { Layer } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";

export const layerCompanionHttpClient = FetchHttpClient.layer.pipe(
  Layer.provide(Layer.succeed(HttpClient.TracerPropagationEnabled, false)),
);
