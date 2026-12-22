import { it } from "@effect/vitest";
import { Context, Effect, Layer, Stream } from "effect";
import { expect } from "vitest";

import { layerQueryClients } from "@zotlit/plugin-services/core/query-client/service.ts";
import { layerLibraryScope } from "@zotlit/plugin-services/obsidian/library-scope/service.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";
import {
  inProcessClient,
  memoryOpener,
  seedWorksSql,
} from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import { layerZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import { layerRcRef } from "@zotlit/zotero-reads/worker/connection.ts";

import { CitationLookup, layerCitationLookup } from "./lookup-service.ts";

import { layerSettings } from "#__fixtures__/settings.ts";

it.effect("builds without waiting for the initial Citation Lookup read", () =>
  Effect.gen(function* () {
    const client = Effect.flatMap(
      inProcessClient(
        layerRcRef(
          memoryOpener(() =>
            seedWorksSql([
              { itemID: 1, key: "ITEMKEY1", citationKey: "first" },
            ]),
          ).open,
        ),
      ),
      (client) =>
        client.Libraries({}).pipe(
          cannotFail("The in-memory database answers Libraries"),
          Effect.as({
            ...client,
            CitationLookup: () => Effect.never,
          }),
        ),
    );
    const context = yield* Layer.build(
      layerCitationLookup.pipe(
        Layer.provide(
          layerLibraryScope.pipe(
            Layer.provideMerge(layerQueryClients),
            Layer.provideMerge(layerZoteroReads(client)),
            Layer.provide(
              layerSettings({
                loadData: async () => ({ __VERSION__: 10 }),
                saveData: async () => {},
              }),
            ),
          ),
        ),
      ),
    );
    const service = Context.get(context, CitationLookup);
    const current = yield* service.current;
    expect(current).toMatchObject({
      status: "pending",
      stopped: false,
    });
    const head = yield* Stream.runHead(service.changes);
    expect(head).toMatchObject({
      value: { status: "pending", stopped: false },
    });
  }),
);
