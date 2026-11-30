import type { MatchRulePaper } from "#__fixtures__/match-rules.ts";
import type { SeededApi } from "#__fixtures__/web-api.ts";
import type { SearchIndexState } from "#contract/rpc.ts";
import type { ReplicaDriver } from "#worker/replica-driver.ts";
import type { Readable, ReplicaStore } from "#worker/replica-store.ts";
import { it } from "@effect/vitest";
import {
  Context,
  DateTime,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Scope,
  Stream,
  SubscriptionRef,
} from "effect";
import { TestClock } from "effect/testing";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect } from "vitest";

import type { ZoteroDatabase } from "@zotlit/db";
import { getIndexedItemsByID, getLibraries } from "@zotlit/db";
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
import { searchIndexSettled } from "#__fixtures__/search-index.ts";
import { seededApi, webApiConfig, keyOwner } from "#__fixtures__/web-api.ts";
import { REPLICA_FILE } from "#contract/web-worker.ts";
import { Connection } from "#worker/connection.ts";
import { ItemSearch, layerFullTextItemSearch } from "#worker/item-search.ts";
import { makeReplicaStore } from "#worker/replica-store.ts";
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
  readonly onCommitApply?: (db: ZoteroDatabase) => void;
}

const REFUSE = (key: string) =>
  `create trigger if not exists itemIndexRefused before insert on itemIndexItems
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
    onCommitApply,
  }: RecordedOptions = {},
): Recorded {
  const driver = nodeReplicaDriver(directory, {
    searchTokenizer:
      tokenizer && LIBRARY ? { library: LIBRARY, version } : null,
  });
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
                    : "drop trigger if exists itemIndexRefused",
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
            onCommitApply?.(handle.db);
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
        layerFullTextItemSearch({ slipTerms: 8 }),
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
    const built = searchIndexSettled(search);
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
    return {
      connection,
      search,
      results,
      keys,
      status,
      built,
      count,
      libraries,
    };
  });

const unindexedReplica = (seeded: SeededApi) =>
  Effect.gen(function* () {
    const directory = mkdtempSync(join(replicas, "held-"));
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

const heldBuild = (
  directory: string,
  until: SearchIndexState["_tag"],
  change: (store: ReplicaStore) => Effect.Effect<void, unknown>,
) =>
  Effect.gen(function* () {
    const store = yield* makeReplicaStore({
      driver: Effect.succeed(
        recordedDriver(directory, { batchRows: 1 }).driver,
      ),
      file: REPLICA_FILE,
      readable: yield* SubscriptionRef.make<Readable>({
        state: "ready",
        error: null,
      }),
    });
    const states = yield* store.searchIndex.changes.pipe(
      Stream.takeUntil((state) => state._tag === until),
      Stream.runCollect,
      Effect.forkChild({ startImmediately: true }),
    );
    yield* store.open;
    const held = yield* Scope.make();
    yield* Scope.provide(store.borrow, held);
    const changing = yield* Effect.forkChild(Effect.orDie(change(store)), {
      startImmediately: true,
    });
    yield* Scope.close(held, Exit.void);
    yield* Fiber.join(changing);
    return { store, states: yield* Fiber.join(states) };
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
                yield* replica.built;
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
              yield* replica.built;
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
              expect(yield* replica.status).toMatchObject({
                _tag: "Incomplete",
              });
              library.updateItem(keyOf(1004), { title: "Second sync" });
              yield* replica.connection.refresh;
              expect(yield* replica.status).toMatchObject({
                _tag: "Incomplete",
              });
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
              yield* replica.built;
              expect(yield* replica.status).toEqual({
                _tag: "Ready",
                updating: false,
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
          yield* resumed.built;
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
              yield* replica.built;
              expect(yield* replica.status).toMatchObject({
                _tag: "Incomplete",
              });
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
          yield* replica.built;
          expect(yield* allResults(replica)).toEqual(expected);
          expect(retried.begins()).toBe(batches - 2);
        }).pipe(Effect.scoped),
    );

    it.effect(
      "keeps the client and the revision token of each library through a build of the index alone",
      () =>
        Effect.gen(function* () {
          const seeded = seededApi(matchRuleSeed(papers(30)), ACCOUNT);
          const replica = yield* openReplica(
            seeded,
            recordedDriver(yield* unindexedReplica(seeded), { batchRows: 2 })
              .driver,
          );
          const tokensOf = (client: ZoteroDatabase) =>
            getLibraries(client).map(({ libraryID }) =>
              replica.connection.libraryRevision!(client, libraryID),
            );
          const held = yield* Scope.make();
          const before = yield* replica.connection.borrow.pipe(
            Scope.provide(held),
          );
          const tokens = tokensOf(before);
          expect(tokens).not.toEqual([]);
          const during = yield* replica.status;
          expect(during).toMatchObject({ _tag: "Building", total: 30 });
          expect(during).not.toMatchObject({ done: 30 });
          yield* Scope.close(held, Exit.void);
          yield* replica.built;
          expect(yield* replica.keys(papers(30)[0]!.title)).not.toEqual([]);
          const after = yield* Effect.scoped(replica.connection.borrow);
          expect(after).toBe(before);
          const kept = tokensOf(after);
          expect(kept).toHaveLength(tokens.length);
          for (const [index, token] of kept.entries())
            expect(token).toBe(tokens[index]);
        }).pipe(Effect.scoped),
    );

    it.effect(
      "answers the state of the index during a build of the online library, without a wait, and tells the change feed the items done after each batch and the end of the build",
      () =>
        Effect.gen(function* () {
          const seeded = seededApi(matchRuleSeed(papers(30)), ACCOUNT);
          const directory = mkdtempSync(join(replicas, "progress-"));
          yield* Effect.scoped(
            Effect.gen(function* () {
              const replica = yield* openReplica(
                seeded,
                recordedDriver(directory, { tokenizer: false }).driver,
              );
              yield* replica.connection.refresh;
            }),
          );
          const replica = yield* openReplica(
            seeded,
            recordedDriver(directory, { batchRows: 2 }).driver,
          );
          const held = yield* Scope.make();
          yield* replica.connection.borrow.pipe(Scope.provide(held));
          const events = yield* replica.search.changes!.pipe(
            Stream.map((event) => event.state),
            Stream.takeUntil((state) => state._tag !== "Building"),
            Stream.runCollect,
            Effect.forkScoped({ startImmediately: true }),
          );
          const during = yield* replica.status;
          expect(during).toMatchObject({ _tag: "Building", total: 30 });
          expect(yield* Effect.flip(replica.keys("ritual"))).toMatchObject({
            _tag: "SearchIndexBuilding",
          });
          yield* Scope.close(held, Exit.void);
          const seen = yield* Fiber.join(events);
          expect(seen.at(-1)).toEqual({ _tag: "Ready", updating: false });
          const done = seen.flatMap((state) =>
            state._tag === "Building" ? [state.done] : [],
          );
          expect(done.length).toBeGreaterThan(1);
          expect(
            done.every((count, i) => i === 0 || count > done[i - 1]!),
          ).toBe(true);
          expect(done.at(-1)).toBe(30);
        }).pipe(Effect.scoped),
    );

    it.effect(
      "answers done of a total through a build of more than one batch, raises the total for an apply that commits during the build, and ends the build with done at the total",
      () =>
        Effect.gen(function* () {
          const seeded = seededApi(matchRuleSeed(papers(30)), ACCOUNT);
          const store = yield* makeReplicaStore({
            driver: Effect.succeed(
              recordedDriver(yield* unindexedReplica(seeded), { batchRows: 2 })
                .driver,
            ),
            file: REPLICA_FILE,
            readable: yield* SubscriptionRef.make<Readable>({
              state: "ready",
              error: null,
            }),
          });
          const states = yield* store.searchIndex.changes.pipe(
            Stream.takeUntil((state) => state._tag === "Ready"),
            Stream.runCollect,
            Effect.forkChild({ startImmediately: true }),
          );
          yield* store.open;
          const held = yield* Scope.make();
          const items = yield* Effect.map(
            Scope.provide(store.borrow, held),
            (db) =>
              Number(
                db.get<{ n: number }>("select count(*) as n from items")!.n,
              ),
          );
          const applying = yield* Effect.forkChild(
            store.apply({
              steps: function* (db) {
                for (const key of ["APPLIED1", "APPLIED2", "APPLIED3"]) {
                  db.run(
                    "create temp table appliedItem as select * from items order by itemID limit 1",
                  );
                  db.run(
                    `update temp.appliedItem set itemID = (select max(itemID) + 1 from items), key = '${key}'`,
                  );
                  db.run("insert into items select * from temp.appliedItem");
                  db.run("drop table temp.appliedItem");
                  yield { applied: 1, total: 1 };
                }
                return [];
              },
              visible: () => true,
            }),
            { startImmediately: true },
          );
          yield* Scope.close(held, Exit.void);
          yield* Fiber.join(applying);
          const seen = yield* Fiber.join(states);
          const building = seen.flatMap((state) =>
            state._tag === "Building" ? [state] : [],
          );

          expect(items).toBe(30);
          expect(seen[0]).toEqual({ _tag: "Building", done: 0, total: items });
          expect(building.map(({ total }) => total)).toContain(items + 3);
          expect(building.every(({ done, total }) => done <= total)).toBe(true);
          expect(building.at(-1)).toEqual({
            _tag: "Building",
            done: items + 3,
            total: items + 3,
          });
          expect(seen.at(-1)).toEqual({ _tag: "Ready", updating: false });
        }).pipe(Effect.scoped),
    );

    it.effect(
      "answers done of a total through the index step of the first apply into an empty replica, and sends no state for an apply that queues nothing",
      () =>
        Effect.gen(function* () {
          const store = yield* makeReplicaStore({
            driver: Effect.succeed(
              recordedDriver(mkdtempSync(join(replicas, "first-"))).driver,
            ),
            file: REPLICA_FILE,
            readable: yield* SubscriptionRef.make<Readable>({
              state: "ready",
              error: null,
            }),
            sliceMillis: 0,
          });
          yield* store.open;
          expect(yield* store.searchIndex.state).toEqual({
            _tag: "Ready",
            updating: false,
          });
          const states = yield* store.searchIndex.changes.pipe(
            Stream.takeUntil((state) => state._tag === "Ready"),
            Stream.runCollect,
            Effect.forkChild({ startImmediately: true }),
          );
          yield* store.apply({
            steps: function* () {
              yield { applied: 0, total: 0 };
              return [];
            },
            visible: () => true,
          });
          yield* store.apply({
            steps: function* (db) {
              db.run(
                `with recursive ids (i) as (values (1) union all select i + 1 from ids where i < 350)
                  insert into items (itemTypeID, libraryID, key)
                  select (select itemTypeID from itemTypesCombined where typeName = 'book'), 1, printf('FIRST%03d', i) from ids`,
              );
              yield { applied: 350, total: 350 };
              return [];
            },
            visible: () => true,
          });
          const seen = yield* Fiber.join(states);
          const building = seen.slice(0, -1);

          expect(building[0]).toEqual({
            _tag: "Building",
            done: 0,
            total: 350,
          });
          expect(building.length).toBeGreaterThan(2);
          expect(
            building.every(
              (state, i) =>
                state._tag === "Building" &&
                state.total === 350 &&
                (i === 0 ||
                  state.done > (building[i - 1] as { done: number }).done),
            ),
          ).toBe(true);
          expect(building.at(-1)).toEqual({
            _tag: "Building",
            done: 350,
            total: 350,
          });
          expect(seen.at(-1)).toEqual({ _tag: "Ready", updating: false });
        }).pipe(Effect.scoped),
    );

    it.effect(
      "times the index step of an apply apart from its steps and commit, inside the time of the apply",
      () =>
        Effect.gen(function* () {
          const store = yield* makeReplicaStore({
            driver: Effect.succeed(
              recordedDriver(mkdtempSync(join(replicas, "timed-"))).driver,
            ),
            file: REPLICA_FILE,
            readable: yield* SubscriptionRef.make<Readable>({
              state: "ready",
              error: null,
            }),
            sliceMillis: 0,
            betweenSlices: TestClock.adjust("10 millis"),
          });
          yield* store.open;
          yield* store.apply({
            steps: function* (db) {
              db.run(
                `with recursive ids (i) as (values (1) union all select i + 1 from ids where i < 350)
                  insert into items (itemTypeID, libraryID, key)
                  select (select itemTypeID from itemTypesCombined where typeName = 'book'), 1, printf('TIMED%03d', i) from ids`,
              );
              yield { applied: 350, total: 350 };
              return [];
            },
            visible: () => true,
          });
          const times = store.report().lastApply!;
          expect(times.indexMillis).toBeGreaterThan(0);
          expect(times.applyMillis - times.indexMillis).toBe(10);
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
            "select count(*) as n from itemIndexItems where itemID not in (select rowid from itemIndex)",
          ),
        ).toBe(0);
        yield* replica.connection.refresh;
        expect(yield* replica.keys("vanishing")).toEqual([changed]);
        expect(yield* replica.status).toEqual({
          _tag: "Ready",
          updating: false,
        });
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
          const indexed = `select count(*) as n from itemIndexItems where libraryID = ${libraryID}`;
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
              "select (select count(*) from itemIndex) - (select count(*) from itemIndexItems) as n",
            ),
          ).toBe(0);
        }).pipe(Effect.scoped),
    );

    it.effect.each([
      ["a word of an unselected library", "Glacail survey notes"],
      [
        "near words of an unselected library",
        "gacail glcail glaail glacil glacal glacai glaaail glabail",
      ],
    ])("corrects a slip with %s present", ([, groupTitle]) =>
      Effect.gen(function* () {
        const glacial = {
          ...papers(1)[0]!,
          key: keyOf(2001),
          title: "Glacial ice cores",
        } satisfies MatchRulePaper;
        const seeded = seededApi(
          matchRuleSeed([...papers(3), glacial]),
          ACCOUNT,
        );
        seeded.api.addGroup(publicGroup.group).putItem({
          key: keyOf(3001),
          itemType: "journalArticle",
          title: groupTitle,
          creators: [],
          dateModified: "2001-01-01T00:00:00Z",
        });
        const replica = yield* openReplica(
          seeded,
          recordedDriver(mkdtempSync(join(replicas, "slip-scope-"))).driver,
        );
        yield* replica.connection.refresh;
        expect(yield* replica.keys("glacail", [1])).toEqual([glacial.key]);
      }).pipe(Effect.scoped),
    );

    it.effect(
      "stores for each paper the Last Activity of a fresh computation after each change of a child, and queues only the items that the sync names and their papers",
      () =>
        Effect.gen(function* () {
          const seeded = seededApi(matchRuleSeed(papers(3)), ACCOUNT);
          const library = seeded.api.library({ type: "user", id: 42 });
          const group = seeded.api.addGroup(publicGroup.group);
          const [first, second, third] = [
            keyOf(1000),
            keyOf(1001),
            keyOf(1002),
          ];
          const epochOf = (iso: string) =>
            DateTime.toEpochMillis(DateTime.makeUnsafe(iso));
          const added = epochOf("2001-01-01T00:00:00Z");
          const at = (day: number) =>
            `2024-01-${String(day).padStart(2, "0")}T00:00:00Z`;
          const ms = (day: number) => epochOf(at(day));
          group.putItem({
            key: "GPAPER01",
            itemType: "journalArticle",
            title: "Group paper on harbours",
            creators: [],
            dateAdded: at(1),
            dateModified: at(1),
          });
          group.putItem({
            key: "GPDF0001",
            itemType: "attachment",
            parentItem: "GPAPER01",
            linkMode: "imported_file",
            contentType: "application/pdf",
            filename: "group.pdf",
            dateAdded: at(1),
            dateModified: at(1),
          });
          let queued: string[] = [];
          const replica = yield* openReplica(
            seeded,
            recordedDriver(mkdtempSync(join(replicas, "activity-")), {
              onCommitApply: (db) => {
                queued = db
                  .all<{ key: string }>(
                    "select coalesce(i.key, '#' || p.itemID) as key from itemIndexPending as p left join items as i on i.itemID = p.itemID",
                  )
                  .map((row) => row.key);
              },
            }).driver,
          );
          const activities = Effect.scoped(
            Effect.map(replica.connection.borrow, (db) => {
              const stored = db.all<{
                itemID: number;
                key: string;
                activity: number | null;
              }>("select itemID, key, activity from itemIndexItems");
              const fresh = new Map(
                getIndexedItemsByID(
                  db,
                  stored.map((row) => Number(row.itemID)),
                ).map((item) => [item.key, item.lastActivity]),
              );
              return stored.map((row) => ({
                key: row.key,
                stored: row.activity === null ? null : Number(row.activity),
                fresh: fresh.get(row.key),
              }));
            }),
          );
          const sync = (
            change: () => void,
            named: readonly string[],
            worked: Readonly<Record<string, number>>,
          ) =>
            Effect.gen(function* () {
              change();
              yield* replica.connection.refresh;
              yield* replica.built;
              const rows = yield* activities;
              expect(rows.filter((row) => row.stored !== row.fresh)).toEqual(
                [],
              );
              expect(
                Object.fromEntries(
                  rows
                    .filter((row) => row.key in worked)
                    .map((row) => [row.key, row.stored]),
                ),
              ).toEqual(worked);
              expect(queued.toSorted()).toEqual([...named].toSorted());
            });
          yield* replica.connection.refresh;
          yield* replica.built;
          expect(
            (yield* activities).filter((row) => row.stored !== row.fresh),
          ).toEqual([]);
          yield* sync(
            () =>
              library.putItem({
                key: "NOTE0001",
                itemType: "note",
                parentItem: first,
                note: "<p>Reading note</p>",
                dateAdded: at(2),
                dateModified: at(2),
              }),
            ["NOTE0001", first],
            { [first]: ms(2) },
          );
          yield* sync(
            () =>
              library.updateItem("NOTE0001", {
                note: "<p>Edited reading note</p>",
                dateModified: at(3),
              }),
            ["NOTE0001", first],
            { [first]: ms(3) },
          );
          yield* sync(
            () => {
              library.putItem({
                key: "PDF00001",
                itemType: "attachment",
                parentItem: second,
                linkMode: "imported_file",
                contentType: "application/pdf",
                filename: "paper.pdf",
                dateAdded: at(2),
                dateModified: at(2),
              });
              library.putItem({
                key: "MARK0001",
                itemType: "annotation",
                parentItem: "PDF00001",
                annotationType: "highlight",
                annotationText: "Marked passage",
                annotationComment: "",
                annotationColor: "#ffd400",
                annotationPageLabel: "1",
                annotationSortIndex: "00000|000000|00000",
                annotationPosition: '{"pageIndex":0,"rects":[[0,0,1,1]]}',
                dateAdded: at(4),
                dateModified: at(4),
              });
            },
            ["PDF00001", "MARK0001", second],
            { [second]: ms(4) },
          );
          yield* sync(
            () =>
              library.updateItem("MARK0001", {
                annotationComment: "Edited comment",
                dateModified: at(5),
              }),
            ["MARK0001", second],
            { [second]: ms(5) },
          );
          yield* sync(
            () => library.trashItem("NOTE0001"),
            ["NOTE0001", first],
            { [first]: added },
          );
          yield* sync(
            () => library.restoreItem("NOTE0001"),
            ["NOTE0001", first],
            { [first]: ms(3) },
          );
          yield* sync(
            () =>
              library.updateItem("PDF00001", {
                lastRead: ms(6) / 1000,
              }),
            ["PDF00001", second],
            { [second]: ms(6) },
          );
          yield* sync(
            () => library.updateItem("PDF00001", { title: "Renamed paper" }),
            ["PDF00001"],
            { [second]: ms(6) },
          );
          yield* sync(
            () =>
              library.putSetting(
                `lastRead_g${publicGroup.group.id}_GPDF0001`,
                ms(7) / 1000,
              ),
            ["GPAPER01"],
            { GPAPER01: ms(7) },
          );
          yield* sync(
            () => library.updateItem(third, { title: "Retitled ledger" }),
            [third],
            { GPAPER01: ms(7) },
          );
          const note = yield* replica.count(
            "select itemID as n from items where key = 'NOTE0001'",
          );
          yield* sync(
            () => library.deleteItem("NOTE0001"),
            [`#${note}`, first],
            { [first]: added },
          );
          yield* sync(
            () =>
              library.putItem({
                key: "MARK0002",
                itemType: "annotation",
                parentItem: "PDF00001",
                annotationType: "highlight",
                annotationText: "Second passage",
                annotationComment: "",
                annotationColor: "#ffd400",
                annotationPageLabel: "2",
                annotationSortIndex: "00001|000000|00000",
                annotationPosition: '{"pageIndex":1,"rects":[[0,0,1,1]]}',
                dateAdded: at(11),
                dateModified: at(11),
              }),
            ["MARK0002", second],
            { [second]: ms(11) },
          );
          const mark2 = yield* replica.count(
            "select itemID as n from items where key = 'MARK0002'",
          );
          yield* sync(
            () => library.deleteItem("MARK0002"),
            [`#${mark2}`, second],
            { [second]: ms(6) },
          );
          yield* sync(
            () =>
              library.putItem({
                key: "PDF00003",
                itemType: "attachment",
                parentItem: first,
                linkMode: "imported_file",
                contentType: "application/pdf",
                filename: "third.pdf",
                lastRead: ms(12) / 1000,
                dateAdded: at(2),
                dateModified: at(2),
              }),
            ["PDF00003", first],
            { [first]: ms(12) },
          );
          const pdf3 = yield* replica.count(
            "select itemID as n from items where key = 'PDF00003'",
          );
          yield* sync(
            () => library.deleteItem("PDF00003"),
            [`#${pdf3}`, first],
            { [first]: added },
          );
          yield* sync(
            () => library.updateItem("PDF00001", { parentItem: third }),
            ["PDF00001", second, third],
            { [second]: added, [third]: ms(6) },
          );
          yield* sync(
            () => library.trashItem("PDF00001"),
            ["PDF00001", third],
            { [third]: added },
          );
          yield* sync(
            () => library.restoreItem("PDF00001"),
            ["PDF00001", third],
            { [third]: ms(6) },
          );
          yield* sync(
            () => library.updateItem("PDF00001", { lastRead: ms(4) / 1000 }),
            ["PDF00001", third],
            { [third]: ms(5) },
          );
          yield* sync(
            () => library.trashItem("MARK0001"),
            ["MARK0001", third],
            { [third]: ms(4) },
          );
          yield* sync(
            () => library.updateItem(third, { dateAdded: at(9) }),
            [third],
            { [third]: ms(9) },
          );
          yield* sync(
            () => {
              library.putItem({
                key: "LONENOTE",
                itemType: "note",
                note: "<p>Standalone note</p>",
                dateAdded: at(8),
                dateModified: at(8),
              });
              library.putItem({
                key: "LONEPDF1",
                itemType: "attachment",
                linkMode: "imported_file",
                contentType: "application/pdf",
                filename: "lone.pdf",
                note: "<p>Note of a standalone attachment</p>",
                dateAdded: at(8),
                dateModified: at(8),
              });
            },
            ["LONENOTE", "LONEPDF1"],
            {},
          );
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

    it.effect(
      "answers an empty recent list for an online library with no items, before and after a sync adds its first paper",
      () =>
        Effect.gen(function* () {
          const seeded = seededApi("", ACCOUNT);
          const replica = yield* openReplica(
            seeded,
            recordedDriver(mkdtempSync(join(replicas, "empty-"))).driver,
          );
          yield* replica.connection.refresh;
          expect(yield* replica.keys("")).toEqual([]);
          const [paper] = papers(1);
          seeded.api.library({ type: "user", id: 42 }).putItem({
            key: paper!.key,
            itemType: "journalArticle",
            title: paper!.title,
            creators: [],
          });
          yield* replica.connection.refresh;
          expect(yield* replica.keys("")).toEqual([paper!.key]);
        }).pipe(Effect.scoped),
    );

    it.effect(
      "ends a first build in Idle when the replica is removed while the build is held",
      () =>
        Effect.gen(function* () {
          const seeded = seededApi(matchRuleSeed(papers(30)), ACCOUNT);
          const { store, states } = yield* heldBuild(
            yield* unindexedReplica(seeded),
            "Idle",
            (store) => store.remove(),
          );
          expect(states[0]).toEqual({ _tag: "Building", done: 0, total: 30 });
          expect(states.at(-1)).toEqual({ _tag: "Idle" });
          expect(yield* store.searchIndex.state).toEqual({ _tag: "Idle" });
          expect(store.report().state).toBe("closed");
        }).pipe(Effect.scoped),
      10_000,
    );

    it.effect(
      "ends a first build in the state of the new file when the replica is replaced while the build is held",
      () =>
        Effect.gen(function* () {
          const seeded = seededApi(matchRuleSeed(papers(30)), ACCOUNT);
          const { store, states } = yield* heldBuild(
            yield* unindexedReplica(seeded),
            "Ready",
            (store) => store.empty(),
          );
          expect(states[0]).toEqual({ _tag: "Building", done: 0, total: 30 });
          expect(states.at(-1)).toEqual({ _tag: "Ready", updating: false });
          expect(yield* store.searchIndex.state).toEqual({
            _tag: "Ready",
            updating: false,
          });
          expect(store.report().state).toBe("open");
        }).pipe(Effect.scoped),
      10_000,
    );
  },
);
