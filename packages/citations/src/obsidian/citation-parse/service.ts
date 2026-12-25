import type { CitationParseClient } from "#core/citation-parse/client.ts";
import { Context, Effect, Layer } from "effect";

import { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { forkAfterGraph } from "@zotlit/plugin-kernel/graph-built.ts";

import { makeRecoveringParseClient } from "#core/citation-parse/recovering-client.ts";
import { connectParseWorker } from "#core/citation-parse/worker-host.ts";

export class CitationParse extends Context.Service<
  CitationParse,
  CitationParseClient
>()("zotlit/citation-parse/CitationParse") {}

declare module "@zotlit/obsidian-kit/view-atoms.ts" {
  interface ViewServiceRegistry {
    CitationParse: CitationParse;
  }
}

/** `workerSource` gives the text of the worker at each start of the worker. */
export const layerCitationParse = (workerSource: Effect.Effect<BlobPart>) =>
  Layer.effect(
    CitationParse,
    Effect.gen(function* () {
      const workspace = yield* Workspace;
      const client = yield* makeRecoveringParseClient(
        Effect.flatMap(workerSource, (source) => connectParseWorker(source)),
      );
      yield* forkAfterGraph(
        Effect.andThen(workspace.layoutReady, client.start),
      );
      return CitationParse.of(client);
    }),
  );
