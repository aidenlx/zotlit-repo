import type { CitationParseClient } from "#core/citation-parse/client.ts";
import { Context, Effect, Layer } from "effect";

import { obsidianEvents } from "@zotlit/obsidian-kit/effect-obsidian-events.ts";
import { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";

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
      const events = yield* obsidianEvents<{ layoutReady: [] }>();
      yield* workspace.layoutReady.pipe(
        Effect.andThen(Effect.sync(() => events.callback("layoutReady")())),
        Effect.forkScoped({ startImmediately: true }),
      );
      yield* events
        .consume(() => client.start)
        .pipe(Effect.forkScoped({ startImmediately: true }));
      return CitationParse.of(client);
    }),
  );
