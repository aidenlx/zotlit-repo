import { it } from "@effect/vitest";
import { Cause, Effect, Exit } from "effect";
import { expect } from "vitest";

import {
  BULK_LIBRARY,
  openScenarioDatabase,
  seedBulkLibrary,
} from "@zotlit/db-testing/scenario";
import { connectClient } from "@zotlit/db/client/node";
import { readLibraries } from "@zotlit/db/item-query";

import { runEffect } from "./__fixtures__/test-helpers.ts";
import { ITEMS } from "./index.ts";
import { consumeQuery } from "./query.ts";
import { ItemQueryScheduler, messageChannelPause } from "./scheduler.ts";

it.effect.each([false, true])(
  "answers a foreground read during a starting-run write (cancel: %s)",
  (cancel) =>
    Effect.promise(async () => {
      using scenario = openScenarioDatabase(connectClient);
      seedBulkLibrary(scenario.sqlite, 200);
      const controller = new AbortController();
      const hostPause = messageChannelPause();
      let answered = false;
      let written = 0;
      let scanned = 0;
      let scannedWhenAnswered = 0;
      let foreground: Promise<void> | undefined;
      const scheduler = new ItemQueryScheduler({
        budgetMs: 0,
        pause: (resume) =>
          hostPause(() => {
            const table = scenario.db.get<{ name: string }>(
              "select name from sqlite_temp_master where name glob 'query_rows_*'",
            );
            const pages = table
              ? Number(
                  scenario.db.get<{ n: number }>(
                    `select count(*) as n from "${table.name}" where run=0`,
                  )!.n,
                )
              : 0;
            if (!foreground && pages === 1) {
              foreground = runEffect(readLibraries, { client: scenario.db })
                .then((read) => {
                  expect(Exit.isSuccess(read.exit)).toBe(true);
                  if (Exit.isSuccess(read.exit))
                    expect(read.exit.value.length).toBeGreaterThan(0);
                  expect(written).toBe(0);
                  expect(
                    Number(
                      scenario.db.get<{ n: number }>(
                        `select count(*) as n from "${table!.name}" where run=0`,
                      )!.n,
                    ),
                  ).toBe(1);
                  answered = true;
                  scannedWhenAnswered = scanned;
                  if (cancel) controller.abort();
                })
                .finally(resume);
            } else resume();
          }),
      });
      const result = await runEffect(
        consumeQuery(
          ITEMS,
          {
            libraries: [BULK_LIBRARY],
            fields: ["title"],
            sort: [{ field: "title", direction: "desc" }],
          },
          () =>
            Effect.succeed({
              write: (rows) =>
                Effect.sync(() => {
                  written += rows.length;
                }),
              end: Effect.sync(() => written),
            }),
        ),
        {
          client: scenario.db,
          budgetBytes: 32768,
          scheduler,
          signal: controller.signal,
          tuning: { scanPageSize: 100, mergeStepSize: 7 },
          onEvent: (event) => {
            if (
              event.type === "statement" &&
              event.statement.reader === "scan-page"
            )
              scanned++;
          },
        },
      );
      await foreground;
      expect(answered).toBe(true);
      expect(scannedWhenAnswered).toBe(1);
      if (cancel) {
        expect(
          Exit.isFailure(result.exit) &&
            Cause.hasInterruptsOnly(result.exit.cause),
        ).toBe(true);
        expect(written).toBe(0);
        expect(scanned).toBe(1);
      } else {
        expect(result.exit).toEqual(Exit.succeed(200));
      }
      expect(
        scenario.db.all(
          "select name from sqlite_temp_master where name glob 'query_*'",
        ),
      ).toEqual([]);
    }),
);
