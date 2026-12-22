import { Effect } from "effect";

import type { ScenarioDatabaseOptions } from "@zotlit/db-testing/scenario";
import { openScenarioDatabase } from "@zotlit/db-testing/scenario";

import { connectClient } from "#desktop/node-client.ts";

export const scenarioDatabase = (options?: ScenarioDatabaseOptions) =>
  Effect.acquireDisposable(
    Effect.sync(() => openScenarioDatabase(connectClient, options)),
  );
