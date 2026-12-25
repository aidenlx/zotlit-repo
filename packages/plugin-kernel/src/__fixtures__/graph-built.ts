import { Effect, Layer } from "effect";

import { GraphBuilt } from "#graph-built.ts";

/** A plugin that has already started: start-up work that waits for it starts while its layer builds. */
export const layerBuiltGraph = Layer.succeed(GraphBuilt, {
  whenBuilt: Promise.resolve(),
  started: Effect.void,
});
