import { Effect, Exit } from "effect";
import { describe, expect, it } from "vitest";

import {
  openScenarioDatabase,
  SCENARIO_LIBRARIES,
} from "@zotlit/db-testing/scenario";
import type { ScenarioDatabase } from "@zotlit/db-testing/scenario";
import { connectClient } from "@zotlit/db/client/node";
import type { NodeDatabaseClient } from "@zotlit/db/client/node";
import { ItemQueryDatabase } from "@zotlit/db/item-query";

import type { RunOptions } from "./__fixtures__/test-helpers.ts";
import { runEffect } from "./__fixtures__/test-helpers.ts";
import type { QueryDataset } from "./index.ts";
import { ANNOTATIONS, collectQuery, ITEMS } from "./index.ts";

type Scenario = ScenarioDatabase<NodeDatabaseClient>;

async function ask(
  scenario: Scenario,
  filter: string,
  {
    dataset = ITEMS,
    tuning,
    revision,
  }: RunOptions & { dataset?: QueryDataset; revision?: object } = {},
) {
  const answer = collectQuery(dataset, {
    libraries: [SCENARIO_LIBRARIES.personal],
    fields: [],
    sort: [],
    filter,
    limit: null,
  });
  const { exit, events } = await runEffect(
    revision
      ? Effect.provideService(answer, ItemQueryDatabase, {
          client: scenario.db,
          libraryRevision: () => revision,
        })
      : answer,
    { client: scenario.db, tuning },
  );
  if (!Exit.isSuccess(exit)) throw new Error(String(exit.cause));
  return {
    keys: exit.value.rows!.map((row) => row.indexedKey),
    readers: events.flatMap((event) =>
      event.type === "statement" ? [event.statement.reader] : [],
    ),
  };
}

const FORCED_SCAN = { forceScan: true };

const oneName = (first: string | null, last: string, fieldMode = 0) => ({
  first,
  last,
  fieldMode,
});

const NAMES = {
  ART2FULL: oneName("Élie", "Bou-Zeid"),
  BK2MNTH2: oneName("E\u{301}LIE", "BOU ZEID"),
  CHP2YEAR: oneName("Miles", "O`Brien"),
  CNF2TEXT: oneName("", "European Health Organization", 1),
  RPT2NDTE: oneName(null, "Straße"),
  ALS2CNFL: oneName("小明", "王"),
  UNI2CDE2: oneName("100%_Raw\\", '"Quoted"'),
  TIE2AAAA: oneName("A".repeat(300), "Kelvin \u{212a}"),
};

function nameCreators({ sqlite }: Scenario) {
  const paper = "(select itemID from items where key = ? and libraryID = 1)";
  for (const [key, { first, last, fieldMode }] of Object.entries(NAMES)) {
    const { lastInsertRowid } = sqlite
      .prepare(
        "insert into creators (firstName, lastName, fieldMode) values (?, ?, ?)",
      )
      .run(first, last, fieldMode);
    sqlite.prepare(`delete from itemCreators where itemID = ${paper}`).run(key);
    sqlite
      .prepare(
        `insert into itemCreators (itemID, creatorID, creatorTypeID, orderIndex) values (${paper}, ?, 1, 0)`,
      )
      .run(key, lastInsertRowid);
  }
}

const TEXTS = [
  "Bou-Zeid",
  "bou-zeid",
  "Élie",
  "elie",
  "ÉLIE",
  "e\u{301}lie bou",
  "e Bou-Z",
  "o'brien",
  "O`Brien",
  "s O",
  "European Health",
  "organization",
  " Organization",
  "strasse",
  "Straße",
  "王",
  "小明 王",
  "100%_raw",
  "_Raw\\",
  'Quoted"',
  "a".repeat(300),
  "A".repeat(1_100),
  "k",
  "\u{212a}",
  "nobody",
];

describe("a condition on a creator name", () => {
  it.each(["contains", "icontains", "startsWith", "endsWith"])(
    "finds with %s in part of a name what the full read finds",
    async (method) => {
      using scenario = openScenarioDatabase(connectClient);
      nameCreators(scenario);
      let found = 0;
      for (const text of TEXTS) {
        const filter = `creators.filter(value.${method}(${JSON.stringify(text)})).length > 0`;
        const swept = await ask(scenario, filter, { tuning: { capRatio: 1 } });
        const scanned = await ask(scenario, filter, { tuning: FORCED_SCAN });
        expect(swept.keys, filter).toEqual(scanned.keys);
        expect(swept.readers).toContain("creator-sweep-window");
        expect(swept.readers).not.toContain("scan-page");
        found += swept.keys.length;
      }
      expect(found).toBeGreaterThan(0);
    },
  );

  it.each(["contains", "icontains"])(
    "finds with creators.%s the whole name that the full read finds",
    async (method) => {
      using scenario = openScenarioDatabase(connectClient);
      nameCreators(scenario);
      const names = Object.values(NAMES).map(({ first, last }) =>
        `${first ?? ""} ${last}`.trim(),
      );
      const found = new Set<string>();
      for (const text of [...names, ...TEXTS]) {
        const filter = `creators.${method}(${JSON.stringify(text)})`;
        const swept = await ask(scenario, filter, { tuning: { capRatio: 1 } });
        const scanned = await ask(scenario, filter, { tuning: FORCED_SCAN });
        expect(swept.keys, filter).toEqual(scanned.keys);
        if (swept.keys.length > 0) found.add(text);
        expect(swept.readers).toContain("creator-sweep-window");
        expect(swept.readers).not.toContain("scan-page");
      }
      expect(names.filter((text) => !found.has(text))).toEqual([]);
    },
  );

  it.each([
    'creators.filter(value.icontains("lovel")).length >= 1',
    '!creators.filter(value.endsWith(" Lovelace")).isEmpty()',
    'creators.containsAny("Ada Lovelace", "Ada Byron")',
    'creators.filter(value.icontains("lovel")).length > 0 && creators.filter(value.icontains("ada")).length > 0',
  ])("reads only the papers of the creators for %s", async (filter) => {
    using scenario = openScenarioDatabase(connectClient);
    const { keys, readers } = await ask(scenario, filter);
    expect(keys).toEqual(["ART2FULL", "CNF2TEXT"]);
    expect(readers).toContain("creator-sweep-window");
    expect(readers).not.toContain("scan-page");
  });

  it.each([
    ['creators.contains("Ada Lovelace")', 'creators.contains("Zoë Ünal")'],
    ['creators.contains("zoe unal")', 'creators.icontains("zoe unal")'],
  ])(
    "finds the papers of the second name after a search for %s in one library revision: %s",
    async (first, second) => {
      using scenario = openScenarioDatabase(connectClient);
      const revision = {};
      await ask(scenario, first, { revision });
      const { keys, readers } = await ask(scenario, second, { revision });
      expect(keys).toEqual(["UNI2CDE2"]);
      expect(readers).toContain("creator-sweep-window");
    },
  );

  it.each([
    'creators.contains("Ada Lovelace") && title.contains("Exact")',
    '(creators.contains("Ada Lovelace") || tags.contains("tie")) && title.contains("Exact")',
    'creators.contains("Ada Lovelace") && tags.contains("methods")',
  ])("takes the papers of the other condition in %s", async (filter) => {
    using scenario = openScenarioDatabase(connectClient);
    const { keys, readers } = await ask(scenario, filter);
    expect(keys).toEqual(["ART2FULL"]);
    expect(readers).not.toContain("creator-sweep-window");
    expect(readers).not.toContain("scan-page");
  });

  it.each([
    'item.creators.filter(value.icontains("lovelace")).length > 0',
    '!item.creators.filter(value.icontains("lovelace")).isEmpty()',
  ])("reads only the Annotations of the papers for %s", async (filter) => {
    const dataset = ANNOTATIONS;
    using scenario = openScenarioDatabase(connectClient, {
      annotations: true,
    });
    const swept = await ask(scenario, filter, {
      dataset,
      tuning: { capRatio: 1 },
    });
    const scanned = await ask(scenario, filter, {
      dataset,
      tuning: FORCED_SCAN,
    });
    expect(swept.keys).not.toEqual([]);
    expect(swept.keys).toEqual(scanned.keys);
    expect(swept.readers).toContain("creator-sweep-window");
    expect(swept.readers).not.toContain("annotation-scan-page");
  });

  it.each([
    'creators.filter(value.icontains("lovelace")).length == 0',
    'creators.filter(value.icontains("lovelace")).isEmpty()',
    'creators.filter(index == 0 && value.icontains("lovelace")).length > 0',
    "creators.filter(value.icontains(title)).length > 0",
    'creators.filter(title.icontains("exact")).length > 0',
    'creators.filter(value.icontains("")).length > 0',
    'creators.filter(value.contains(" ")).length > 0',
    'tags.filter(value.icontains("read")).length > 0',
  ])("leaves %s to the full read", async (filter) => {
    using scenario = openScenarioDatabase(connectClient);
    const run = await ask(scenario, filter);
    const scanned = await ask(scenario, filter, { tuning: FORCED_SCAN });
    expect(run.keys).toEqual(scanned.keys);
    expect(run.readers).not.toContain("creator-sweep-window");
  });
});
