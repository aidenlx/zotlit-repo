import { expect, it } from "@effect/vitest";
import { Effect } from "effect";

import { SCENARIO_LIBRARIES } from "@zotlit/db-testing/scenario";

import { scenarioDatabase } from "./__fixtures__/scenario-database.ts";
import {
  ItemQueryDatabase,
  ItemQueryStatementObserver,
  readCollectionPaths,
  readAttachmentCandidateSet,
  readParentCandidateSet,
  readAttachmentScanPage,
  readAttachmentUniverseRows,
  readAttachmentRowCount,
  readAttachmentHydrateChunk,
} from "./index.ts";

it.effect(
  "reads only live Attachments that are top-level or belong to a live top-level Item of the Target Library",
  () =>
    Effect.gen(function* () {
      const scenario = yield* scenarioDatabase({ annotations: true });
      const run = <A, E>(effect: Effect.Effect<A, E, ItemQueryDatabase>) =>
        Effect.provideService(effect, ItemQueryDatabase, {
          client: scenario.db,
        });
      const rows = yield* run(
        readAttachmentScanPage({ libraryID: 1, afterItemID: 0 }),
      );
      expect(rows.map((row) => row.key)).toEqual([
        "PDF2LIVE",
        "URL2LIVE",
        "WEB2LIVE",
        "PDF2LINK",
        "PDF2SOLO",
      ]);
      expect(rows.map((row) => row.parent?.key ?? null)).toEqual([
        "ART2FULL",
        "ART2FULL",
        "ART2FULL",
        "ART2FULL",
        null,
      ]);
      const attachmentScanPage = yield* run(
        readAttachmentScanPage({
          libraryID: 1,
          afterItemID: rows[0]!.itemID,
          size: 1,
        }),
      );
      expect(attachmentScanPage).toEqual([rows[1]]);
      const attachmentRowCount = yield* run(readAttachmentRowCount(1));
      expect(attachmentRowCount).toBe(5);
      expect(
        (yield* run(
          readAttachmentScanPage({
            libraryID: SCENARIO_LIBRARIES.group.libraryID,
            afterItemID: 0,
          }),
        )).map((row) => row.key),
      ).toEqual(["PDF2GRUP"]);
      const ids = (
        scenario.sqlite.prepare("select itemID from itemAttachments").all() as {
          itemID: number;
        }[]
      ).map((row) => row.itemID);
      const attachmentUniverseRows = yield* run(
        readAttachmentUniverseRows({ libraryID: 1, itemIDs: ids }),
      );
      expect(attachmentUniverseRows).toEqual(rows);
      const hydrated = yield* run(
        readAttachmentHydrateChunk({ rows, details: true, tags: true }),
      );
      expect(hydrated.get(rows[0]!.itemID)).toMatchObject({
        details: {
          title: "Full Text PDF",
          contentType: "application/pdf",
          linkMode: 0,
        },
        tags: [],
      });
    }),
);

it.effect(
  "finds bounded candidates through Attachment fields and parent Collections",
  () =>
    Effect.gen(function* () {
      const scenario = yield* scenarioDatabase({ annotations: true });
      const run = <A, E>(effect: Effect.Effect<A, E, ItemQueryDatabase>) =>
        Effect.provideService(effect, ItemQueryDatabase, {
          client: scenario.db,
        });
      const ids = yield* run(
        readAttachmentCandidateSet({
          libraryID: 1,
          leaf: { kind: "key", value: "PDF2LINK" },
          limit: 1,
        }),
      );
      expect(
        (yield* run(
          readAttachmentUniverseRows({ libraryID: 1, itemIDs: ids }),
        )).map((row) => row.key),
      ).toEqual(["PDF2LINK"]);
      const attachmentCandidateSet = yield* run(
        readAttachmentCandidateSet({
          libraryID: 1,
          leaf: { kind: "contentType", value: "application/pdf" },
          limit: 1,
        }),
      );
      expect(attachmentCandidateSet).toHaveLength(1);
    }),
);

it.effect(
  "reads Tags and parent Collection candidates in one statement per requested chunk",
  () =>
    Effect.gen(function* () {
      const scenario = yield* scenarioDatabase({ annotations: true });
      const readers: string[] = [];
      const run = <A, E>(effect: Effect.Effect<A, E, ItemQueryDatabase>) =>
        effect.pipe(
          Effect.provideService(ItemQueryDatabase, { client: scenario.db }),
          Effect.provideService(ItemQueryStatementObserver, (statement) => {
            readers.push(statement.reader);
          }),
        );
      const collectionIDs = [
        ...(yield* run(readCollectionPaths({ libraryID: 1 }))),
      ]
        .filter(([, path]) => path.join("/") === "Thesis/Methods")
        .map(([id]) => id);
      const live = (
        leaf: Parameters<typeof readAttachmentCandidateSet>[0]["leaf"],
      ) =>
        Effect.gen(function* () {
          const itemIDs = yield* run(
            readAttachmentCandidateSet({ libraryID: 1, leaf, limit: 100 }),
          );
          const rows = yield* run(
            readAttachmentUniverseRows({ libraryID: 1, itemIDs }),
          );
          return rows.map((row) => row.key);
        });
      const liveResult = yield* live({
        kind: "tag",
        value: "attachment-method",
      });
      expect(liveResult).toEqual(["PDF2LINK"]);
      const linkedUrlKeys = yield* live({
        kind: "linkMode",
        value: "linked_url",
      });
      expect(linkedUrlKeys).toEqual(["URL2LIVE"]);
      expect(
        (yield* run(
          readAttachmentUniverseRows({
            libraryID: 1,
            itemIDs: (yield* run(
              readParentCandidateSet({
                libraryID: 1,
                relation: "attachment-item",
                budget: 3000,
                limit: 100,
                leaf: { kind: "collection", collectionIDs },
              }),
            )).itemIDs,
          }),
        )).map((row) => row.key),
      ).toEqual(["PDF2LIVE", "URL2LIVE", "WEB2LIVE", "PDF2LINK"]);
      const rows = yield* run(
        readAttachmentScanPage({ libraryID: 1, afterItemID: 0 }),
      );
      readers.length = 0;
      yield* run(readAttachmentHydrateChunk({ rows }));
      expect(readers).toEqual([]);
      const tagged = yield* run(
        readAttachmentHydrateChunk({ rows, tags: true }),
      );
      expect(readers).toEqual(["attachment-tags"]);
      expect(tagged.get(rows[3]!.itemID)).toEqual({
        tags: ["attachment-method"],
      });
      readers.length = 0;
      yield* run(readAttachmentHydrateChunk({ rows, details: true }));
      expect(readers).toEqual(["attachment-details"]);
    }),
);

it.effect(
  "reads bounded Attachment and parent key lists inside one Library",
  () =>
    Effect.gen(function* () {
      const scenario = yield* scenarioDatabase({ annotations: true });
      const run = <A, E>(effect: Effect.Effect<A, E, ItemQueryDatabase>) =>
        Effect.provideService(effect, ItemQueryDatabase, {
          client: scenario.db,
        });
      const live = (
        libraryID: number,
        leaf: Parameters<typeof readAttachmentCandidateSet>[0]["leaf"],
      ) =>
        Effect.gen(function* () {
          const itemIDs = yield* run(
            readAttachmentCandidateSet({ libraryID, leaf, limit: 100 }),
          );
          const rows = yield* run(
            readAttachmentUniverseRows({ libraryID, itemIDs }),
          );
          return rows.map((row) => row.key);
        });
      const liveResult = yield* live(1, {
        kind: "keys",
        keys: [
          "PDF2LIVE",
          "PDF2TRSH",
          "PDF2SOLO",
          "PDF2DEAD",
          "PDF2CHLD",
          "PDF2GRUP",
        ],
      });
      expect(liveResult).toEqual(["PDF2LIVE", "PDF2SOLO"]);
      const groupKeys = yield* live(SCENARIO_LIBRARIES.group.libraryID, {
        kind: "keys",
        keys: ["PDF2LIVE", "PDF2GRUP"],
      });
      expect(groupKeys).toEqual(["PDF2GRUP"]);
      expect(
        (yield* run(
          readAttachmentUniverseRows({
            libraryID: 1,
            itemIDs: (yield* run(
              readParentCandidateSet({
                libraryID: 1,
                relation: "attachment-item",
                budget: 3000,
                limit: 100,
                leaf: { kind: "keys", keys: ["ART2FULL"] },
              }),
            )).itemIDs,
          }),
        )).map((row) => row.key),
      ).toEqual(["PDF2LIVE", "URL2LIVE", "WEB2LIVE", "PDF2LINK"]);
      const emptyKeys = yield* live(1, { kind: "keys", keys: [] });
      expect(emptyKeys).toEqual([]);
      expect(
        (yield* run(
          readParentCandidateSet({
            relation: "attachment-item",
            budget: 3000,
            libraryID: 1,
            leaf: { kind: "keys", keys: ["ART2FULL"] },
            limit: 2,
          }),
        )).itemIDs,
      ).toHaveLength(2);
    }),
);

it.effect.each([
  ["application/pdf", 0, "pdf"],
  ["application/epub+zip", 0, "epub"],
  ["text/html", 1, "web"],
  ["application/xhtml+xml", 1, "web"],
  ["application/pdf", 3, "web"],
  [null, 0, "other"],
] as const)(
  "finds fileType candidates for %s, link mode %s",
  ([contentType, linkMode, expected]) =>
    Effect.gen(function* () {
      const scenario = yield* scenarioDatabase({ annotations: true });
      scenario.sqlite
        .prepare("update itemAttachments set contentType = ?, linkMode = ?")
        .run(contentType, linkMode);
      const run = <A, E>(effect: Effect.Effect<A, E, ItemQueryDatabase>) =>
        Effect.provideService(effect, ItemQueryDatabase, {
          client: scenario.db,
        });
      for (const value of ["pdf", "epub", "web", "other", "unknown"]) {
        const candidates = yield* run(
          readAttachmentCandidateSet({
            libraryID: 1,
            leaf: { kind: "fileType", value },
            limit: 100,
          }),
        );
        const rows = yield* run(
          readAttachmentUniverseRows({ libraryID: 1, itemIDs: candidates }),
        );
        expect(rows.map((row) => row.key)).toEqual(
          value === expected
            ? ["PDF2LIVE", "URL2LIVE", "WEB2LIVE", "PDF2LINK", "PDF2SOLO"]
            : [],
        );
      }
    }),
);
