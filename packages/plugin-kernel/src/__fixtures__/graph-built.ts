import { Effect, Layer } from "effect";

import { GraphBuilt, graphBuiltOf } from "#graph-built.ts";

/** A plugin that has already started: start-up work that waits for it starts while its layer builds. */
export const layerBuiltGraph = Layer.sync(GraphBuilt, () =>
  graphBuiltOf(Promise.resolve(), Effect.void),
);
