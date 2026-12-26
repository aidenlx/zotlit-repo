import type { CitationParseClient } from "#core/citation-parse/client.ts";
import { Context, Effect, Layer } from "effect";

import { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { forkAfterGraph } from "@zotlit/plugin-kernel/graph-built.ts";
import { makePackEntry } from "@zotlit/plugin-services/obsidian/managed-binary/pack-entry.ts";
import type { PackScript } from "@zotlit/resource-pack/script.ts";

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

export const layerCitationParse = (workerScript: PackScript) =>
  Layer.effect(
    CitationParse,
    Effect.gen(function* () {
      const workspace = yield* Workspace;
      const entry = yield* makePackEntry({
        pack: "core",
        source: workerScript,
        label: "citation parse worker",
        noticeOnRefusal: true,
        logCategory: ["citation-parse"],
      });
      const client = yield* makeRecoveringParseClient((waiting) =>
        Effect.flatMap(entry.whenReady(waiting), ({ bytes }) =>
          connectParseWorker(bytes),
        ),
      );
      yield* forkAfterGraph(
        Effect.andThen(workspace.layoutReady, client.start),
      );
      return CitationParse.of(client);
    }),
  );
