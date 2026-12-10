import { Context, Layer } from "effect";

/** Settles after the graph is acquired: a port that opens UI waits for it. */
export class GraphBuilt extends Context.Service<
  GraphBuilt,
  { readonly whenBuilt: Promise<void> }
>()("zotlit/shell/GraphBuilt") {}

export function makeGraphBuilt(): {
  readonly layer: Layer.Layer<GraphBuilt>;
  readonly settle: () => void;
} {
  const { promise, resolve } = Promise.withResolvers<void>();
  return {
    layer: Layer.succeed(GraphBuilt, { whenBuilt: promise }),
    settle: () => resolve(),
  };
}
