import { Exit } from "effect";
import { expect, it } from "vitest";

import {
  openScenarioDatabase,
  SCENARIO_LIBRARIES,
} from "@zotlit/db-testing/scenario";
import { connectClient } from "@zotlit/db/client/node";

import { runEffect } from "./__fixtures__/test-helpers.ts";
import { listQueryValues } from "./query-values.ts";

const { personal } = SCENARIO_LIBRARIES;

it("lists the Tags whose name holds the typed text, ignoring letter case and accents", async () => {
  using scenario = openScenarioDatabase(connectClient);
  const tags = async (match: string) => {
    const { exit } = await runEffect(
      listQueryValues(personal, { kind: "tags", match, limit: null }),
      { client: scenario.db },
    );
    if (!Exit.isSuccess(exit)) throw new Error(String(exit));
    return exit.value.values.map((value) =>
      typeof value === "string" ? value : value.name,
    );
  };
  expect(await tags("eclair")).toEqual(["eclair", "Éclair"]);
  expect(await tags("ÉCLAIR")).toEqual(["eclair", "Éclair"]);
});
