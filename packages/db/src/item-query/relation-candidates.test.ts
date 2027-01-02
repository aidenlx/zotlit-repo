import { expect, it } from "@effect/vitest";
import { Effect } from "effect";

import { scenarioDatabase } from "./__fixtures__/scenario-database.ts";
import {
  ItemQueryDatabase,
  ItemQueryStatementObserver,
  readRelationCandidateSet,
  readParentCandidateSet,
  readUniverseRows,
  readAttachmentUniverseRows,
} from "./index.ts";

it.effect(
  "maps element candidates to live top-level Items in one statement per chunk",
  () =>
    Effect.gen(function* () {
      const scenario = yield* scenarioDatabase({ annotations: true });
      const statements: string[] = [];
      const run = <A, E>(effect: Effect.Effect<A, E, ItemQueryDatabase>) =>
        effect.pipe(
          Effect.provideService(ItemQueryDatabase, { client: scenario.db }),
          Effect.provideService(ItemQueryStatementObserver, ({ reader }) =>
            statements.push(reader),
          ),
        );
      const ids = (
        scenario.sqlite.prepare("select itemID from items").all() as {
          itemID: number;
        }[]
      ).map((row) => row.itemID);
      yield* run(readUniverseRows({ libraryID: 1, itemIDs: [] }));
      for (const relation of [
        "item-attachments",
        "item-annotations",
        "attachment-annotations",
      ] as const) {
        yield* run(
          readRelationCandidateSet({ relation, libraryID: 1, itemIDs: ids }),
        );
        statements.length = 0;
        const itemIDs = yield* run(
          readRelationCandidateSet({ relation, libraryID: 1, itemIDs: ids }),
        );
        expect(statements).toEqual(["relation-candidate-set"]);
        const rows = yield* run(
          relation === "attachment-annotations"
            ? readAttachmentUniverseRows({ libraryID: 1, itemIDs })
            : readUniverseRows({ libraryID: 1, itemIDs }),
        );
        expect(rows.map((row) => row.key).sort()).toEqual(
          relation === "attachment-annotations"
            ? ["PDF2LINK", "PDF2LIVE", "PDF2SOLO"]
            : ["ART2FULL", "PDF2SOLO"],
        );
        expect(new Set(itemIDs)).toEqual(
          new Set(rows.map((row) => row.itemID)),
        );
        expect(new Set(itemIDs).size).toBe(itemIDs.length);
        const relationCandidateSet = yield* run(
          readRelationCandidateSet({ relation, libraryID: -1, itemIDs: ids }),
        );
        expect(relationCandidateSet).toEqual([]);
        statements.length = 0;
        const emptyInputSet = yield* run(
          readRelationCandidateSet({ relation, libraryID: 1, itemIDs: [] }),
        );
        expect(emptyInputSet).toEqual([]);
        expect(statements).toEqual([]);
      }
    }),
);

it.effect.each([
  "attachment-item",
  "annotation-item",
  "annotation-attachment",
] as const)(
  "bounds the composed Parent Record selection %s within its Target Library",
  (relation) =>
    Effect.gen(function* () {
      const scenario = yield* scenarioDatabase({ annotations: true });
      const run = <A, E>(effect: Effect.Effect<A, E, ItemQueryDatabase>) =>
        Effect.provideService(effect, ItemQueryDatabase, {
          client: scenario.db,
        });
      const read = (options: {
        libraryID: number;
        limit?: number;
        budget?: number;
      }) =>
        readParentCandidateSet({
          limit: 500,
          budget: 3000,
          ...options,
          relation,
          leaf: {
            kind: "keys",
            keys: [
              relation === "annotation-attachment" ? "PDF2LIVE" : "ART2FULL",
            ],
          },
        });
      const all = yield* run(read({ libraryID: 1 }));
      expect(all.itemIDs.length).toBeGreaterThan(1);
      expect(all.exhausted).toBe(false);
      expect((yield* run(read({ libraryID: 1, limit: 1 }))).itemIDs).toEqual(
        all.itemIDs.slice(0, 1),
      );
      expect((yield* run(read({ libraryID: 1, budget: 1 }))).exhausted).toBe(
        true,
      );
      const budgetedMissing = yield* run(read({ libraryID: -1, budget: 1 }));
      expect(budgetedMissing).toEqual({
        itemIDs: [],
        exhausted: false,
      });
      const unboundedMissing = yield* run(read({ libraryID: -1 }));
      expect(unboundedMissing).toEqual({
        itemIDs: [],
        exhausted: false,
      });
    }),
);
