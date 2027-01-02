import { it } from "@effect/vitest";
import { DateTime, Effect } from "effect";
import { expect } from "vitest";

import { openScenarioDatabase } from "@zotlit/db-testing/scenario";
import { connectClient } from "@zotlit/db/client/node";
import { ItemQueryDatabase } from "@zotlit/db/item-query";
import { MY_LIBRARY_SCOPE } from "@zotlit/zotero-reads/contract/library-scope.ts";

import type { AnswerViewJob } from "./answer.ts";
import { answerView } from "./answer.ts";

const READ_AT = DateTime.makeUnsafe("2040-01-01T00:00:00Z").epochMilliseconds;

const RECENT: AnswerViewJob = {
  command: "zotlit:query",
  schema: false,
  scope: MY_LIBRARY_SCOPE,
  uses: { PDF2LIVE: READ_AT },
  view: {
    from: "items",
    fields: ["lastActivity", "lastActivitySource"],
    sort: [{ field: "lastActivity", direction: "desc" }],
    limit: 1,
  },
};

it.effect(
  "ranks a PDF with no paper by its read, and then the paper that it gets",
  () =>
    Effect.gen(function* () {
      const scenario = yield* Effect.acquireRelease(
        Effect.sync(() => openScenarioDatabase(connectClient)),
        (opened) => Effect.sync(() => opened.close()),
      );
      const fileUnder = (parentItemID: string) =>
        scenario.sqlite.exec(`
          update itemAttachments set parentItemID = ${parentItemID}
          where itemID = (select itemID from items where key = 'PDF2LIVE')
        `);
      const newest = Effect.map(
        answerView(RECENT, {}).pipe(
          Effect.provideService(ItemQueryDatabase, { client: scenario.db }),
        ),
        ({ view }) => (view.kind === "result" ? view.result.rows : view),
      );
      fileUnder("null");
      const before = yield* newest;
      expect(before).toMatchObject([
        { indexedKey: "PDF2LIVE", values: { lastActivitySource: "use" } },
      ]);

      fileUnder(
        "(select itemID from items where key = 'ART2FULL' and libraryID = 1)",
      );
      const after = yield* newest;
      expect(after).toMatchObject([
        {
          indexedKey: "ART2FULL",
          values: {
            lastActivity: "2040-01-01T00:00:00Z",
            lastActivitySource: "use",
          },
        },
      ]);
    }),
);
