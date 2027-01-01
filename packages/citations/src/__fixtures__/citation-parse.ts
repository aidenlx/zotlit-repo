import type { GraphBuilt } from "@zotlit/plugin-kernel/graph-built.ts";
import { Effect, Layer } from "effect";

import { MemoryWorkspace } from "@zotlit/obsidian-kit/__fixtures__/obsidian-workspace.ts";
import { layerWorkspaceFrom } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { layerBuiltGraph } from "@zotlit/plugin-kernel/__fixtures__/graph-built.ts";
import { buildRuntime } from "@zotlit/plugin-kernel/effect-layer.ts";
import { layerPackDevice } from "@zotlit/plugin-services/obsidian/managed-binary/__fixtures__/managed-binary.ts";

import type { ParseRequest } from "#core/citation-parse/client.ts";
import { CitationParse, layerCitationParse } from "#obsidian/citation-parse/service.ts";

function openParseHarness(ready: boolean, graph: Layer.Layer<GraphBuilt>) {
  const stack = new AsyncDisposableStack();
  const workspace = new MemoryWorkspace({ layoutReady: ready });
  const runtime = buildRuntime(
    layerCitationParse({ kind: "inline", text: "" }).pipe(
      Layer.provide([
        layerWorkspaceFrom(workspace),
        layerPackDevice({}),
        graph,
      ]),
    ),
    stack,
  );
  return {
    runtime,
    parser: runtime.runSync(CitationParse),
    layoutReady: () => workspace.layoutReady(),
    context: () => runtime.context(),
    resources: stack.move(),
  };
}

export const makeParseHarness = Effect.fnUntraced(function* (
  ready: boolean = false,
  graph: Layer.Layer<GraphBuilt> = layerBuiltGraph,
) {
  const harness = openParseHarness(ready, graph);
  yield* Effect.promise(() => harness.context());
  return yield* Effect.acquireRelease(
    Effect.succeed({
      runtime: harness.runtime,
      parser: harness.parser,
      layoutReady: harness.layoutReady,
    }),
    () => Effect.promise(() => harness.resources.disposeAsync()),
  );
});

export const cancellableParse = Effect.fnUntraced(function* (
  parser: CitationParse["Service"],
  request: ParseRequest,
) {
  return yield* Effect.forkChild(parser.parse(request), {
    startImmediately: true,
  });
});
