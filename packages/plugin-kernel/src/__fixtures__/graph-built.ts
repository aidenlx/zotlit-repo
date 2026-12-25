import { Layer } from "effect";

import { GraphBuilt } from "#graph-built.ts";

/** A graph that has already been built: start-up work that waits for it starts in the next task. */
export const layerBuiltGraph = Layer.succeed(GraphBuilt, {
  whenBuilt: Promise.resolve(),
});
