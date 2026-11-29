import type { MatchRulePaper } from "#__fixtures__/match-rules.ts";
import type { SeededApi } from "#__fixtures__/web-api.ts";
import type { ReplicaDriver } from "#worker/replica-driver.ts";
import { it } from "@effect/vitest";
import { Context, Deferred, Effect, Exit, Layer } from "effect";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect } from "vitest";

import publicGroup from "@zotlit/db/replica/web-api-public-group.json" with { type: "json" };
import { hostLibrary } from "@zotlit/search-tokenizer/libraries.ts";
import type {
  WebApiCollection,
  WebApiGroup,
  WebApiItem,
  WebApiLibrary,
} from "@zotlit/zotero-types/web-api";

import { nodeReplicaDriver } from "./replica-driver-node.ts";

import { matchRuleSeed } from "#__fixtures__/match-rules.ts";
import { seededApi, webApiConfig, keyOwner } from "#__fixtures__/web-api.ts";
import { Connection } from "#worker/connection.ts";
import { ItemSearch, layerFullTextItemSearch } from "#worker/item-search.ts";
import { layerWebApiSource } from "#worker/web-api-source.ts";

const LIBRARY = hostLibrary();
const ACCOUNT = { userID: 42, username: "reader" } as const;
const KEY_ALPHABET = "23456789ABCDEFGHIJKLMNPQRSTUVWXYZ";
const WORDS =
  "ritual memory labour archive frontier empire coastal river migration ledger theory market protest garden plague harbour letters ballad colonial urban".split(
    " ",
  );
const SURNAMES =
  "Okafor Lindqvist Haddad Moreau Kovač Müller O'Brien Tanaka Silva Nguyen".split(
    " ",
  );
const CJK = "研究 社会 教育 歴史 文化 経済 言語 処理".split(" ");

const keyOf = (index: number) => {
  let rest = index;
  let key = "";
  for (let i = 0; i < 8; i++) {
    key = KEY_ALPHABET[rest % KEY_ALPHABET.length]! + key;
    rest = Math.floor(rest / KEY_ALPHABET.length);
  }
  return key;
};

const pick = <A>(list: readonly A[], n: number): A => list[n % list.length]!;

function papers(count: number): MatchRulePaper[] {
  return Array.from({ length: count }, (_, index) => {
    const cjk = index % 7 === 0;
    const title = cjk
      ? [
          pick(CJK, index),
          pick(CJK, index * 3 + 1),
          pick(CJK, index * 5 + 2),
        ].join("")
      : [
          pick(WORDS, index),
          pick(WORDS, index * 7 + 3),
          pick(WORDS, index * 11 + 5),
        ].join(" ");
    const surname = pick(SURNAMES, index * 13);
    const year = String(1950 + (index % 70));
    return {
      key: keyOf(index + 1000),
      itemType: "journalArticle",
      title,
      creators: [["Ada", surname]],
      year,
      venue: `${pick(WORDS, index * 17)} review`,
      court: null,
      citationKey: `${surname.toLowerCase().replaceAll(/[^a-z]/gu, "")}${year}${index}`,
      language: cjk ? "ja" : "en",
    } satisfies MatchRulePaper;
  });
}

const QUERIES = [
  "",
  "a",
  "th",
  "ri",
  "ritual",
  "ritual mem",
  "okafor",
  "okafor 1977",
  "muller",
  "o'brien",
  "brien",
  "lindqvst",
  "haddad labour",
  "研究",
  "歴史と",
  "社会",
  "教",
  "review",
  "harbour letters",
  "theory market protest",
  "kovac",
  "silva1960",
];

const replicas = mkdtempSync(join(tmpdir(), "zotlit-full-text-"));
afterAll(() => rmSync(replicas, { recursive: true, force: true }));

interface Recorded {
  readonly driver: ReplicaDriver;
  readonly begins: () => number;
}

interface RecordedOptions {
  readonly version?: number;
  readonly batchRows?: number;
  readonly tokenizer?: boolean;
  readonly refusedKey?: string;
  readonly onCommit?: () => void;
  readonly failCommit?: { current: boolean };
}

const REFUSE = (key: string) =>
  `create trigger if not exists replicaSearchRefused before insert on replicaSearchItems
    when new.key = '${key}' begin select raise(abort, 'refused row'); end`;

function recordedDriver(
  directory: string,
  {
    version = 1,
    batchRows,
    tokenizer = true,
    refusedKey,
    onCommit,
    failCommit,
  }: RecordedOptions = {},
): Recorded {
  const driver = nodeReplicaDriver(
    directory,
    tokenizer && LIBRARY ? { library: LIBRARY, version } : null,
  );
  let begins = 0;
  return {
    driver: {
      ...driver,
      ...(driver.fullText &&
        batchRows !== undefined && {
          fullText: {
            ...driver.fullText,
            sizes: { ...driver.fullText.sizes, batchRows },
          },
        }),
      open: (file) => {
        const handle = driver.open(file);
        return {
          ...handle,
          exec: (text) => {
            if (text === "begin immediate") {
              begins++;
              if (driver.fullText)
                handle.exec(
                  refusedKey
                    ? REFUSE(refusedKey)
                    : "drop trigger if exists replicaSearchRefused",
                );
            }
            handle.exec(text);
            if (text === "commit") onCommit?.();
          },
          commitApply: () => {
            if (failCommit?.current) {
              failCommit.current = false;
              handle.exec("rollback");
              throw new Error("The disk is full");
            }
            handle.commitApply();
          },
        };
      },
    },
    begins: () => begins,
  };
}

const openReplica = (seeded: SeededApi, driver: ReplicaDriver) =>
  Effect.gen(function* () {
    const context = yield* Layer.build(
      Layer.provideMerge(
        layerFullTextItemSearch({ slipTerms: 8, tokenizerVersion: 1 }),
        layerWebApiSource({
          driver: Effect.succeed(driver),
          fetch: seeded.fetch,
          initial: webApiConfig(seeded.key, {
            consentedUserID: keyOwner(seeded),
          }),
        }),
      ),
    );
    const connection = Context.get(context, Connection);
    const search = Context.get(context, ItemSearch);
    const results = (query: string, libraryIDs: readonly number[] = [1]) =>
      Effect.map(search.search({ libraryIDs, query, limit: 50 }), (hits) =>
        hits.map((hit) => [hit.item.key, hit.matches] as const),
      );
    const keys = (query: string, libraryIDs?: readonly number[]) =>
      Effect.map(results(query, libraryIDs), (hits) =>
        hits.map(([key]) => key),
      );
    const status = search.status;
    const libraries = (query: string, libraryIDs: readonly number[]) =>
      Effect.map(search.search({ libraryIDs, query, limit: 50 }), (hits) =>
        hits.map((hit) => hit.item.libraryID),
      );
    const count = (text: string) =>
      Effect.scoped(
        Effect.map(connection.borrow, (db) =>
          Number(db.get<{ n: number }>(text)!.n),
        ),
      );
    return { connection, results, keys, status, count, libraries };
  });

const allResults = (opened: Effect.Success<ReturnType<typeof openReplica>>) =>
  Effect.forEach(QUERIES, (query) =>
    Effect.map(opened.results(query), (hits) => ({ query, hits })),
  );

const freshResults = (seeded: SeededApi) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fresh = yield* openReplica(
        seeded,
        recordedDriver(mkdtempSync(join(replicas, "fresh-"))).driver,
      );
      yield* fresh.connection.refresh;
      return yield* allResults(fresh);
    }),
  );

describe.skipIf(LIBRARY === null)(
  `the full-text index of the online library${LIBRARY === null ? ` (skipped: packages/search-tokenizer/libraries has no library for ${process.platform} ${process.arch})` : ""}`,
  () => {
    it.effect(
      "finds an item by its new title when the sync that changed it has committed, and no item that the sync trashed or deleted",
      () =>
        Effect.gen(function* () {
          const seeded = seededApi(matchRuleSeed(papers(40)), ACCOUNT);
          const library = seeded.api.library({ type: "user", id: 42 });
          const replica = yield* openReplica(
            seeded,
            recordedDriver(mkdtempSync(join(replicas, "sync-"))).driver,
          );
          yield* replica.connection.refresh;
          const [first, second, third] = [
            keyOf(1001),
            keyOf(1002),
            keyOf(1003),
          ];
          expect(yield* replica.keys("quetzalcoatl")).toEqual([]);
          library.updateItem(first, { title: "Quetzalcoatl and the archive" });
          library.trashItem(second);
          library.deleteItem(third);
          library.putItem({
            key: "NEWITEM2",
            itemType: "journalArticle",
            title: "Quetzalcoatl in the harbour",
            creators: [],
          });
          expect(yield* replica.keys("quetzalcoatl")).toEqual([]);
          yield* replica.connection.refresh;
          expect((yield* replica.keys("quetzalcoatl")).sort()).toEqual(
            [first, "NEWITEM2"].sort(),
          );
          expect(yield* replica.results("quetzal")).toContainEqual([
            first,
            [[0, 12]],
          ]);
          expect(yield* replica.keys(second)).toEqual([]);
          expect(yield* replica.keys(third)).toEqual([]);
          library.restoreItem(second);
          yield* replica.connection.refresh;
          expect(yield* replica.keys(second)).toEqual([second]);
        }).pipe(Effect.scoped),
    );

    it.effect(
      "gives the results of a fresh build after updates of 1, 100 and 5,000 items",
      () =>
        Effect.gen(function* () {
          const seeded = seededApi(matchRuleSeed(papers(5_200)), ACCOUNT);
          const library = seeded.api.library({ type: "user", id: 42 });
          const replica = yield* openReplica(
            seeded,
            recordedDriver(mkdtempSync(join(replicas, "updated-"))).driver,
          );
          yield* replica.connection.refresh;
          let changed = 0;
          for (const count of [1, 100, 5_000]) {
            for (let i = 0; i < count; i++, changed++)
              library.updateItem(keyOf(1000 + ((changed * 37) % 5_200)), {
                title: `${pick(WORDS, changed * 3)} ledger ${pick(CJK, changed)}史 ${changed}`,
                creators: [
                  {
                    creatorType: "author",
                    firstName: "Ada",
                    lastName: pick(SURNAMES, changed),
                  },
                ],
              });
            yield* replica.connection.refresh;
            const updated = yield* allResults(replica);
            expect(updated.some(({ hits }) => hits.length > 0)).toBe(true);
            expect(updated).toEqual(yield* freshResults(seeded));
          }
        }).pipe(Effect.scoped),
      120_000,
    );

    it.effect(
      "builds the index of a replica made before it in bounded batches, rebuilds it for another tokenizer version, opens it with no build at the same version, and catches up on a sync applied with no tokenizer",
      () =>
        Effect.gen(function* () {
          const seeded = seededApi(matchRuleSeed(papers(30)), ACCOUNT);
          const directory = mkdtempSync(join(replicas, "versions-"));
          const opened = (options: Parameters<typeof recordedDriver>[1]) =>
            Effect.gen(function* () {
              const recorded = recordedDriver(directory, options);
              const replica = yield* openReplica(seeded, recorded.driver);
              return { ...recorded, replica };
            });
          yield* Effect.scoped(
            Effect.gen(function* () {
              const { replica } = yield* opened({ tokenizer: false });
              yield* replica.connection.refresh;
            }),
          );
          const expected = yield* freshResults(seeded);
          for (const [version, builds] of [
            [1, true],
            [1, false],
            [2, true],
          ] as const) {
            yield* Effect.scoped(
              Effect.gen(function* () {
                const { replica, begins } = yield* opened({
                  version,
                  batchRows: 4,
                });
                expect(yield* allResults(replica)).toEqual(expected);
                expect(begins()).toBe(builds ? Math.ceil(30 / 4) : 0);
              }),
            );
          }
          seeded.api.library({ type: "user", id: 42 }).updateItem(keyOf(1005), {
            title: "Applied without the tokenizer",
          });
          yield* Effect.scoped(
            Effect.gen(function* () {
              const { replica } = yield* opened({ tokenizer: false });
              yield* replica.connection.refresh;
            }),
          );
          yield* Effect.scoped(
            Effect.gen(function* () {
              const { replica, begins } = yield* opened({
                version: 2,
                batchRows: 4,
              });
              expect(yield* replica.keys("without tokenizer")).toEqual([
                keyOf(1005),
              ]);
              expect(begins()).toBe(1);
            }),
          );
        }).pipe(Effect.scoped),
    );

    it.effect(
      "commits a sync when one item cannot enter the index, answers search as not complete until a later sync indexes it, and then finds it",
      () =>
        Effect.gen(function* () {
          const seeded = seededApi(matchRuleSeed(papers(12)), ACCOUNT);
          const library = seeded.api.library({ type: "user", id: 42 });
          const directory = mkdtempSync(join(replicas, "refused-"));
          const refused = keyOf(1003);
          yield* Effect.scoped(
            Effect.gen(function* () {
              const replica = yield* openReplica(
                seeded,
                recordedDriver(directory, { refusedKey: refused }).driver,
              );
              yield* replica.connection.refresh;
              expect(
                yield* replica.count("select count(*) as n from items"),
              ).toBe(12);
              expect(yield* Effect.flip(replica.keys("ritual"))).toMatchObject({
                _tag: "SearchIndexIncomplete",
                message: expect.stringContaining(
                  "The search index is not complete",
                ),
              });
              expect(yield* replica.status).toMatchObject({ kind: "failed" });
              library.updateItem(keyOf(1004), { title: "Second sync" });
              yield* replica.connection.refresh;
              expect(yield* replica.status).toMatchObject({ kind: "failed" });
            }),
          );
          library.updateItem(keyOf(1005), { title: "Third sync" });
          yield* Effect.scoped(
            Effect.gen(function* () {
              const replica = yield* openReplica(
                seeded,
                recordedDriver(directory).driver,
              );
              yield* replica.connection.refresh;
              expect(yield* replica.status).toEqual({
                kind: "ready",
                version: "1",
              });
              expect(yield* replica.keys(refused)).toEqual([refused]);
              expect(yield* allResults(replica)).toEqual(
                yield* freshResults(seeded),
              );
            }),
          );
        }).pipe(Effect.scoped),
    );

    it.effect(
      "resumes a streamed build that stopped with its Worker or failed on an item, with no batch built twice",
      () =>
        Effect.gen(function* () {
          const seeded = seededApi(matchRuleSeed(papers(30)), ACCOUNT);
          const expected = yield* freshResults(seeded);
          const batches = Math.ceil(30 / 4);
          const unindexed = () =>
            Effect.gen(function* () {
              const directory = mkdtempSync(join(replicas, "resumed-"));
              yield* Effect.scoped(
                Effect.gen(function* () {
                  const replica = yield* openReplica(
                    seeded,
                    recordedDriver(directory, { tokenizer: false }).driver,
                  );
                  yield* replica.connection.refresh;
                }),
              );
              return directory;
            });

          const stopped = yield* unindexed();
          const firstBatch = yield* Deferred.make<void>();
          const before = recordedDriver(stopped, {
            batchRows: 4,
            onCommit: () => Deferred.doneUnsafe(firstBatch, Exit.void),
          });
          yield* Effect.scoped(
            Effect.andThen(
              openReplica(seeded, before.driver),
              Deferred.await(firstBatch),
            ),
          );
          const after = recordedDriver(stopped, { batchRows: 4 });
          const resumed = yield* openReplica(seeded, after.driver);
          expect(yield* allResults(resumed)).toEqual(expected);
          expect(before.begins()).toBeLessThan(batches);
          expect(before.begins() + after.begins()).toBe(batches);

          const failed = yield* unindexed();
          yield* Effect.scoped(
            Effect.gen(function* () {
              const replica = yield* openReplica(
                seeded,
                recordedDriver(failed, {
                  batchRows: 4,
                  refusedKey: keyOf(1010),
                }).driver,
              );
              expect(yield* replica.status).toMatchObject({ kind: "failed" });
              expect(yield* Effect.flip(replica.keys("ritual"))).toMatchObject({
                _tag: "SearchIndexIncomplete",
                message: expect.stringContaining(
                  "The search index is not complete",
                ),
              });
            }),
          );
          const retried = recordedDriver(failed, { batchRows: 4 });
          const replica = yield* openReplica(seeded, retried.driver);
          expect(yield* allResults(replica)).toEqual(expected);
          expect(retried.begins()).toBe(batches - 2);
        }).pipe(Effect.scoped),
    );

    it.effect("rolls the index back with an apply that does not commit", () =>
      Effect.gen(function* () {
        const seeded = seededApi(matchRuleSeed(papers(12)), ACCOUNT);
        const library = seeded.api.library({ type: "user", id: 42 });
        const failCommit = { current: false };
        const replica = yield* openReplica(
          seeded,
          recordedDriver(mkdtempSync(join(replicas, "rolled-")), {
            failCommit,
          }).driver,
        );
        yield* replica.connection.refresh;
        const changed = keyOf(1002);
        const title = (yield* replica.results(changed))[0];
        library.updateItem(changed, { title: "Vanishing ledger" });
        failCommit.current = true;
        yield* Effect.flip(replica.connection.refresh);
        expect(yield* replica.keys("vanishing")).toEqual([]);
        expect((yield* replica.results(changed))[0]).toEqual(title);
        expect(
          yield* replica.count(
            "select count(*) as n from replicaSearchItems where itemID not in (select rowid from replicaSearch)",
          ),
        ).toBe(0);
        yield* replica.connection.refresh;
        expect(yield* replica.keys("vanishing")).toEqual([changed]);
        expect(yield* replica.status).toEqual({ kind: "ready", version: "1" });
      }).pipe(Effect.scoped),
    );

    it.effect(
      "removes the index rows of a group library that the key no longer reads",
      () =>
        Effect.gen(function* () {
          const seeded = seededApi(matchRuleSeed(papers(5)), ACCOUNT);
          const group = publicGroup.group as unknown as WebApiGroup;
          seeded.api.addGroup(group).load({
            library: publicGroup.items[0]!.library as unknown as WebApiLibrary,
            group,
            collections:
              publicGroup.collections as unknown as WebApiCollection[],
            items: publicGroup.items as unknown as WebApiItem[],
          });
          const replica = yield* openReplica(
            seeded,
            recordedDriver(mkdtempSync(join(replicas, "group-"))).driver,
          );
          yield* replica.connection.refresh;
          const libraryID = yield* replica.count(
            `select libraryID as n from groups where groupID = ${group.id}`,
          );
          const indexed = `select count(*) as n from replicaSearchItems where libraryID = ${libraryID}`;
          expect(
            yield* replica.keys("zotero web api", [1, libraryID]),
          ).toContain("KC6WFG78");
          expect(yield* replica.count(indexed)).toBeGreaterThan(0);
          seeded.api.leaveGroup(group.id);
          yield* replica.connection.refresh;
          expect(yield* replica.keys("zotero web api", [1, libraryID])).toEqual(
            [],
          );
          expect(yield* replica.count(indexed)).toBe(0);
          expect(
            yield* replica.count(
              "select (select count(*) from replicaSearch) - (select count(*) from replicaSearchItems) as n",
            ),
          ).toBe(0);
        }).pipe(Effect.scoped),
    );

    it.effect(
      "orders items with the same key and date by the requested library order",
      () =>
        Effect.gen(function* () {
          const seeded = seededApi(matchRuleSeed(papers(3)), ACCOUNT);
          const group = publicGroup.group as unknown as WebApiGroup;
          const shared = keyOf(1001);
          const dateModified = "2001-01-01T00:00:00Z";
          seeded.api.library({ type: "user", id: 42 }).updateItem(shared, {
            title: "Tied ledger of harbours",
            dateModified,
          });
          seeded.api.addGroup(group).putItem({
            key: shared,
            itemType: "journalArticle",
            title: "Tied ledger of harbours",
            creators: [],
            dateModified,
          });
          const replica = yield* openReplica(
            seeded,
            recordedDriver(mkdtempSync(join(replicas, "tied-"))).driver,
          );
          yield* replica.connection.refresh;
          const libraryID = yield* replica.count(
            `select libraryID as n from groups where groupID = ${group.id}`,
          );
          for (const query of [shared, "ti"]) {
            expect(yield* replica.libraries(query, [libraryID, 1])).toEqual([
              libraryID,
              1,
            ]);
            expect(yield* replica.libraries(query, [1, libraryID])).toEqual([
              1,
              libraryID,
            ]);
          }
        }).pipe(Effect.scoped),
    );
  },
);
