import { Effect, Layer } from "effect";

import { openScenarioDatabase } from "@zotlit/db-testing/scenario";
import { connectClient } from "@zotlit/db/client/node";
import { ItemQueryDatabase } from "@zotlit/db/item-query";
import { MY_LIBRARY_SCOPE } from "@zotlit/zotero-reads/contract/library-scope.ts";

import { QueryService } from "#obsidian/item-query/service.ts";
import { answerView } from "#worker/item-query/answer.ts";

export function openScenarioQueries() {
  const scenario = openScenarioDatabase(connectClient, { annotations: true });
  const layer = Layer.mock(QueryService, {
    run: (view) =>
      answerView(
        { command: "zotlit:query", schema: false, scope: MY_LIBRARY_SCOPE, view },
        {},
      ).pipe(
        Effect.provideService(ItemQueryDatabase, { client: scenario.db }),
        Effect.map((answer) => answer.view),
      ),
  });
  return { layer, sqlite: scenario.sqlite, [Symbol.dispose]: () => scenario.close() };
}
