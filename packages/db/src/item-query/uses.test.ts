import { expect, it } from "@effect/vitest";
import { Effect } from "effect";

import { scenarioDatabase } from "./__fixtures__/scenario-database.ts";
import {
  ItemQueryDatabase,
  readActivitySignals,
  readUsesByPaper,
} from "./index.ts";

it.effect(
  "gives the Use of an attachment to its paper of the same Library, and the newest Use to a paper that has several",
  () =>
    Effect.gen(function* () {
      const { db: client } = yield* scenarioDatabase({
        annotations: true,
      });
      const uses = yield* readUsesByPaper({
        PDF2LIVE: 30,
        PDF2LINK: 20,
        ART2FULL: 10,
        PDF2GRUPg4815: 5,
        ART2FULLg4815: 7,
        PDF2GRUP: 1,
        ABSNT234: 3,
      }).pipe(Effect.provideService(ItemQueryDatabase, { client }));
      expect(uses).toEqual({
        ART2FULL: 30,
        ART2FULLg4815: 7,
        PDF2GRUP: 1,
        ABSNT234: 3,
      });
    }),
);

it.effect(
  "reads the last read and the marks of a standalone file as its own activity",
  () =>
    Effect.gen(function* () {
      const { db: client, sqlite } = yield* scenarioDatabase({
        annotations: true,
      });
      const { itemID } = sqlite
        .prepare("select itemID from items where key = 'PDF2SOLO'")
        .get() as { itemID: number };
      sqlite
        .prepare("update itemAttachments set lastRead = 1000 where itemID = ?")
        .run(itemID);
      const signals = yield* readActivitySignals([itemID]).pipe(
        Effect.provideService(ItemQueryDatabase, { client }),
      );
      expect(signals.get(itemID)).toMatchObject({
        read: 1_000_000,
        annotation: expect.any(Number) as number,
      });
    }),
);
