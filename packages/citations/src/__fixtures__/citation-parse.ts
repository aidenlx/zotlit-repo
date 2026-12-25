import { Effect, Layer } from "effect";

import { MemoryWorkspace } from "@zotlit/obsidian-kit/__fixtures__/obsidian-workspace.ts";
import { layerWorkspaceFrom } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { buildRuntime } from "@zotlit/plugin-kernel/effect-layer.ts";

import type { ParseRequest } from "#core/citation-parse/client.ts";
import { CitationParse, layerCitationParse } from "#obsidian/citation-parse/service.ts";

function openParseHarness(ready: boolean) {
  const stack = new AsyncDisposableStack();
  const workspace = new MemoryWorkspace({ layoutReady: ready });
  const runtime = buildRuntime(
    layerCitationParse(Effect.succeed("")).pipe(
      Layer.provide(layerWorkspaceFrom(workspace)),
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
) {
  const harness = openParseHarness(ready);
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
