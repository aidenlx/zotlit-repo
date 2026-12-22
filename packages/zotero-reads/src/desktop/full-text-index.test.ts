import type { MatchRulePaper } from "#__fixtures__/match-rules.ts";
import type { SeededApi } from "#__fixtures__/web-api.ts";
import type { DbUnavailable, SearchIndexState } from "#contract/rpc.ts";
import type { ReplicaDriver, ReplicaHandle } from "#worker/replica-driver.ts";
import type { WebApiSourceOptions } from "#worker/web-api-source.ts";
import { it } from "@effect/vitest";
import {
  Context,
  DateTime,
  Deferred,
  Effect,
  Fiber,
  Layer,
  Stream,
} from "effect";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect } from "vitest";

import { UNIT_INDEX_VERSION } from "@zotlit/db/__fixtures__/internals";
import { computeLastActivity } from "@zotlit/db/__fixtures__/library-reads";
import { hostLibrary } from "@zotlit/search-tokenizer/libraries.ts";
import { layerWebApiFetch } from "@zotlit/web-library/fake-zotero-api";
import type {
  Collection as WebApiCollection,
  Group as WebApiGroup,
  Item as WebApiItem,
  Library as WebApiLibrary,
} from "@zotlit/zotero-api";
import publicGroup from "@zotlit/zotero-api/fixtures/web-api-public-group.json" with { type: "json" };

import { nodeReplicaDriver } from "./replica-driver-node.ts";
import { loadSearchTokenizer } from "./search-tokenizer.ts";

import { findRequest } from "#__fixtures__/find-jobs.ts";
import { matchRuleSeed } from "#__fixtures__/match-rules.ts";
import { searchIndexSettled } from "#__fixtures__/search-index.ts";
import { seededApi, webApiConfig, keyOwner } from "#__fixtures__/web-api.ts";
import { REPLICA_FILES } from "#contract/web-worker.ts";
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
  readonly refusedKey?: string;
  readonly failCommit?: { current: boolean };
}

const REFUSE = (key: string) =>
  `create trigger if not exists itemIndexRefused before insert on itemIndexItems
    when new.key = '${key}' begin select raise(abort, 'refused row'); end`;

function recordedDriver(
  directory: string,
  { version = 1, refusedKey, failCommit }: RecordedOptions = {},
): Recorded {
  const driver = nodeReplicaDriver(directory, {
    searchTokenizer: LIBRARY ? { library: LIBRARY, version } : null,
  });
  let begins = 0;
  return {
    driver: {
      ...driver,
      open: (file) => {
        const handle = driver.open(file);
        return {
          ...handle,
          run: (text) => {
            if (text === "begin immediate") {
              begins++;
              if (driver.fullText)
                handle.exec(
                  refusedKey
                    ? REFUSE(refusedKey)
                    : "drop trigger if exists itemIndexRefused",
                );
            }
            handle.run(text);
          },
          commitApply: () => {
            if (failCommit?.current) {
              failCommit.current = false;
              handle.run("rollback");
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

function servedDriver(directory: string, options?: RecordedOptions) {
  const { driver } = recordedDriver(directory, options);
  let served: ReplicaHandle | undefined;
  return {
    driver: {
      ...driver,
      open: (file: string) => {
        served = driver.open(file);
        return served;
      },
    } satisfies ReplicaDriver,
    served: () => served!,
  };
}

const openReplica = (
  seeded: SeededApi,
  driver: ReplicaDriver,
  options: Partial<
    Pick<WebApiSourceOptions, "observer" | "betweenSlices" | "syncOnOpen">
  > = {},
) =>
  Effect.gen(function* () {
    const context = yield* Layer.build(
      Layer.provideMerge(
        layerFullTextItemSearch({ slipTerms: 8 }),
        layerWebApiSource({
          driver: Effect.succeed(driver),
          ...options,
          initial: webApiConfig(seeded.key, {
            consentedUserID: keyOwner(seeded),
          }),
        }).pipe(Layer.provide(layerWebApiFetch(seeded.fetch))),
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

const allResults = (opened: Effect.Success<ReturnType<typeof openReplica>>) =>
  Effect.forEach(
    QUERIES,
    (query) => Effect.map(opened.results(query), (hits) => ({ query, hits })),
    { concurrency: 1 },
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

function unitState(rows: (text: string) => readonly Record<string, unknown>[]) {
  const value = (text: string) => Object.values(rows(text)[0] ?? {})[0];
  return {
    mark: value("pragma user_version"),
    libraries: rows("select libraryID, version from libraries"),
    items: value("select count(*) from itemIndexItems"),
    version: value("select value from unitIndexMeta where key = 'version'"),
    cursor: value("select value from unitIndexMeta where key = 'cursor'"),
    units: value("select count(*) from unitIndexUnits"),
  };
}

function fileUnitState(directory: string) {
  const path = join(directory, REPLICA_FILES[0]);
  using db = new DatabaseSync(path, { readOnly: true });
  return {
    file: statSync(path).ino,
    ...unitState((text) => db.prepare(text).all()),
  };
}

const SEARCH_ROWS = `select d.libraryID, d.key, d.citationKey, d.modified, d.activity,
  s.title, s.shortTitle, s.creators, s.venue, s.year
  from itemIndexItems as d join itemIndex as s on s.rowid = d.itemID order by d.libraryID, d.key`;

function readFile<A>(
  directory: string,
  read: (rows: (text: string) => Record<string, unknown>[]) => A,
): A {
  using db = new DatabaseSync(join(directory, REPLICA_FILES[0]), {
    allowExtension: true,
  });
  loadSearchTokenizer(db, LIBRARY!);
  return read((text) => db.prepare(text).all());
}

function changeFile(directory: string, change: string): void {
  using db = new DatabaseSync(join(directory, REPLICA_FILES[0]));
  db.exec(change);
}

function fileItemState(directory: string) {
  return {
    file: statSync(join(directory, REPLICA_FILES[0])).ino,
    ...readFile(directory, (rows) => ({
      mark: rows("pragma user_version"),
      libraries: rows("select libraryID, version from libraries"),
      items: rows("select key, version from items order by libraryID, key"),
      synced: rows(
        "select libraryType, remoteID, state, sinceVersion from replicaSyncLibraries order by libraryType, remoteID",
      ),
      versions: rows("select key, value from itemIndexMeta order by key"),
      indexes: rows(
        "select name from sqlite_master where type = 'index' and tbl_name = 'itemIndexItems' and sql is not null order by name",
      ),
      queue: rows(
        "select name from sqlite_master where name = 'itemIndexPending'",
      ),
      rows: rows(SEARCH_ROWS),
    })),
  };
}

const ABSTRACT_PAPER = {
  key: "ABSTRACT",
  itemType: "journalArticle",
  title: "A paper with an abstract",
  abstractNote: "Harbour ledgers of river towns",
  creators: [],
} as const;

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
          const keys = yield* replica.keys("quetzalcoatl");
          expect(keys).toEqual([]);
          library.updateItem(first, { title: "Quetzalcoatl and the archive" });
          library.trashItem(second);
          library.deleteItem(third);
          library.putItem({
            key: "NEWITEM2",
            itemType: "journalArticle",
            title: "Quetzalcoatl in the harbour",
            creators: [],
          });
          const staleKeys = yield* replica.keys("quetzalcoatl");
          expect(staleKeys).toEqual([]);
          yield* replica.connection.refresh;
          expect((yield* replica.keys("quetzalcoatl")).sort()).toEqual(
            [first, "NEWITEM2"].sort(),
          );
          const results = yield* replica.results("quetzal");
          expect(results).toContainEqual([first, [[0, 12]]]);
          const trashedSecond = yield* replica.keys(second);
          expect(trashedSecond).toEqual([]);
          const trashedThird = yield* replica.keys(third);
          expect(trashedThird).toEqual([]);
          library.restoreItem(second);
          yield* replica.connection.refresh;
          const restoredKeys = yield* replica.keys(second);
          expect(restoredKeys).toEqual([second]);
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
            const freshResultsResult = yield* freshResults(seeded);
            expect(updated).toEqual(freshResultsResult);
          }
        }).pipe(Effect.scoped),
      120_000,
    );

    it.effect(
      "opens a complete replica with no write, and builds the index of another tokenizer version again in the same file",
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
          const expected = yield* freshResults(seeded);
          yield* Effect.scoped(
            Effect.gen(function* () {
              const { replica } = yield* opened({});
              yield* replica.connection.refresh;
            }),
          );
          yield* Effect.scoped(
            Effect.gen(function* () {
              const { replica, begins } = yield* opened({});
              yield* replica.built;
              const allResultsResult = yield* allResults(replica);
              expect(allResultsResult).toEqual(expected);
              expect(begins()).toBe(0);
            }),
          );
          seeded.api.library({ type: "user", id: 42 }).updateItem(keyOf(1005), {
            title: "Built again for the new tokenizer",
          });
          const file = statSync(join(directory, REPLICA_FILES[0])).ino;
          yield* Effect.scoped(
            Effect.gen(function* () {
              const { replica } = yield* opened({ version: 2 });
              yield* replica.connection.refresh;
              yield* replica.built;
              const keys = yield* replica.keys("new tokenizer");
              expect(keys).toEqual([keyOf(1005)]);
              const allResultsResult = yield* allResults(replica);
              const freshResultsResult = yield* freshResults(seeded);
              expect(allResultsResult).toEqual(freshResultsResult);
            }),
          );
          expect(statSync(join(directory, REPLICA_FILES[0])).ino).toBe(file);
        }).pipe(Effect.scoped),
    );

    it.effect(
      "builds the units after the first sync: the commit of the sync is complete with no units, and the units are complete when the sync ends",
      () =>
        Effect.gen(function* () {
          const seeded = seededApi(matchRuleSeed(papers(30)), ACCOUNT);
          seeded.api.library({ type: "user", id: 42 }).putItem(ABSTRACT_PAPER);
          const { driver } = recordedDriver(
            mkdtempSync(join(replicas, "first-units-")),
          );
          let served: ReplicaHandle | undefined;
          const state = () =>
            unitState((text) => served!.db.all<Record<string, unknown>>(text));
          const committed: ReturnType<typeof unitState>[] = [];
          const replica = yield* openReplica(
            seeded,
            {
              ...driver,
              open: (file) => {
                const handle = driver.open(file);
                if (file === REPLICA_FILES[0]) served = handle;
                return handle;
              },
            },
            {
              observer: {
                staged: () => undefined,
                applied: () => void committed.push(state()),
              },
            },
          );
          yield* replica.connection.refresh;
          expect(
            committed.map(({ mark, cursor, units, version }) => ({
              complete: Number(mark) % 2 === 1,
              cursor,
              units,
              version,
            })),
          ).toEqual([
            {
              complete: true,
              cursor: 0,
              units: 0,
              version: UNIT_INDEX_VERSION,
            },
          ]);
          expect(state()).toMatchObject({
            cursor: undefined,
            units: 1,
            version: UNIT_INDEX_VERSION,
          });
        }).pipe(Effect.scoped),
    );

    it.effect(
      "syncs again for a refresh that comes while a sync builds its units, so that refresh gives the changes made after that sync fetched",
      () =>
        Effect.gen(function* () {
          const seeded = seededApi(matchRuleSeed(papers(300)), ACCOUNT);
          const library = seeded.api.library({ type: "user", id: 42 });
          let applied = false;
          let connection: Connection["Service"] | undefined;
          let late: Fiber.Fiber<void, DbUnavailable> | undefined;
          const replica = yield* openReplica(
            seeded,
            recordedDriver(mkdtempSync(join(replicas, "late-refresh-"))).driver,
            {
              syncOnOpen: false,
              observer: {
                staged: () => undefined,
                applied: () => {
                  if (applied) return;
                  applied = true;
                  library.updateItem(keyOf(1001), {
                    title: "Quetzalcoatl after the fetch",
                  });
                },
              },
              betweenSlices: Effect.suspend(() =>
                applied && !late && connection
                  ? Effect.map(
                      Effect.forkDetach(connection.refresh),
                      (fiber) => {
                        late = fiber;
                      },
                    )
                  : Effect.yieldNow,
              ),
            },
          );
          connection = replica.connection;
          yield* replica.connection.refresh;
          const before = yield* replica.keys("quetzalcoatl");
          yield* Fiber.join(late!);
          const after = yield* replica.keys("quetzalcoatl");
          expect({ before, after }).toEqual({
            before: [],
            after: [keyOf(1001)],
          });
        }).pipe(Effect.scoped),
    );

    it.effect.each([
      [
        "an older unit version",
        "update unitIndexMeta set value = 0 where key = 'version'",
      ],
      [
        "no unit tables",
        "drop table unitIndex; drop table unitIndexUnits; drop table unitIndexMeta",
      ],
    ] as const)(
      "opens a replica that has %s with its item rows, its library version and its file, makes new unit tables, and asks for no item",
      ([, change]) =>
        Effect.gen(function* () {
          const seeded = seededApi(matchRuleSeed(papers(30)), ACCOUNT);
          seeded.api.library({ type: "user", id: 42 }).putItem(ABSTRACT_PAPER);
          const directory = mkdtempSync(join(replicas, "old-units-"));
          const synced = Effect.scoped(
            Effect.flatMap(
              openReplica(seeded, recordedDriver(directory).driver),
              (replica) => replica.connection.refresh,
            ),
          );
          yield* synced;
          const before = fileUnitState(directory);
          {
            using db = new DatabaseSync(join(directory, REPLICA_FILES[0]), {
              allowExtension: true,
            });
            loadSearchTokenizer(db, LIBRARY!);
            db.exec(change);
          }
          const requests = seeded.api.requests.length;
          yield* synced;
          expect(fileUnitState(directory)).toEqual(before);
          expect(
            seeded.api.requests
              .slice(requests)
              .filter((request) => request.query.itemKey !== undefined),
          ).toEqual([]);
        }),
    );

    it.effect.each([
      [
        "an older index version",
        "update itemIndexMeta set value = 0 where key = 'index'",
      ],
      [
        "another tokenizer version",
        "update itemIndexMeta set value = 0 where key = 'tokenizer'",
      ],
    ] as const)(
      "opens a replica whose item index has %s with its file, items and library versions, says that the index builds until the next sync builds it again in place, and asks for no item",
      ([, change]) =>
        Effect.gen(function* () {
          const seeded = seededApi(matchRuleSeed(papers(30)), ACCOUNT);
          const directory = mkdtempSync(join(replicas, "old-items-"));
          const synced = Effect.scoped(
            Effect.flatMap(
              openReplica(seeded, recordedDriver(directory).driver),
              (replica) =>
                Effect.andThen(replica.connection.refresh, allResults(replica)),
            ),
          );
          yield* synced;
          const first = seeded.api.requests.length;
          const expected = yield* synced;
          const unchanged = seeded.api.requests.length - first;
          const before = fileItemState(directory);
          changeFile(directory, change);
          const requests = seeded.api.requests.length;
          const answers: { readonly _tag: string; readonly total?: number }[] =
            [];
          const after = yield* Effect.scoped(
            Effect.gen(function* () {
              let probe: Effect.Effect<void> = Effect.void;
              const replica = yield* openReplica(
                seeded,
                recordedDriver(directory).driver,
                {
                  syncOnOpen: false,
                  betweenSlices: Effect.suspend(() => probe),
                },
              );
              probe = Effect.map(
                Effect.result(
                  replica.search.search({
                    libraryIDs: [1],
                    query: "ritual",
                    limit: 5,
                  }),
                ),
                (answer) =>
                  void answers.push(
                    answer._tag === "Success"
                      ? { _tag: "Answered" }
                      : answer.failure._tag === "SearchIndexBuilding"
                        ? {
                            _tag: answer.failure._tag,
                            total: answer.failure.total,
                          }
                        : { _tag: answer.failure._tag },
                  ),
              );
              yield* probe;
              yield* replica.connection.refresh;
              return {
                status: yield* replica.status,
                results: yield* allResults(replica),
              };
            }),
          );
          expect(answers.length).toBeGreaterThan(1);
          expect(answers).toEqual(
            answers.map(() => ({
              _tag: "SearchIndexBuilding",
              total: before.rows.length,
            })),
          );
          expect(after).toEqual({
            status: { _tag: "Ready", updating: false },
            results: expected,
          });
          expect(fileItemState(directory)).toEqual(before);
          const sent = seeded.api.requests.slice(requests);
          expect({
            requests: sent.length,
            items: sent.filter(
              (request) => request.query.itemKey !== undefined,
            ),
          }).toEqual({ requests: unchanged, items: [] });
        }),
    );

    it.effect(
      "answers Building for the unit index of a replica that the app of another tokenizer version opens, until its build",
      () =>
        Effect.gen(function* () {
          const seeded = seededApi(matchRuleSeed(papers(12)), ACCOUNT);
          seeded.api.library({ type: "user", id: 42 }).putItem(ABSTRACT_PAPER);
          const directory = mkdtempSync(join(replicas, "unit-tokenizer-"));
          yield* Effect.scoped(
            Effect.flatMap(
              openReplica(seeded, recordedDriver(directory).driver),
              (replica) => replica.connection.refresh,
            ),
          );
          const units = (
            replica: Effect.Success<ReturnType<typeof openReplica>>,
          ) =>
            Effect.map(
              replica.search.find(
                findRequest("ledgers", { kinds: ["abstract"] }),
              ),
              ({ indexes, hits }) => ({
                state: indexes[0]!.state._tag,
                keys: hits.map(({ key }) => key),
              }),
            );
          const answers = yield* Effect.scoped(
            Effect.gen(function* () {
              const replica = yield* openReplica(
                seeded,
                recordedDriver(directory, { version: 2 }).driver,
                { syncOnOpen: false },
              );
              const opened = yield* units(replica);
              yield* replica.connection.refresh;
              return { opened, built: yield* units(replica) };
            }),
          );
          expect(answers).toEqual({
            opened: { state: "Building", keys: [] },
            built: { state: "Ready", keys: ["ABSTRACT"] },
          });
        }),
    );

    it.effect(
      "opens a replica whose item index has another version with no write, clears the old index in steps, and goes on with the clear after a close between two steps",
      () =>
        Effect.gen(function* () {
          const seeded = seededApi(matchRuleSeed(papers(30)), ACCOUNT);
          const directory = mkdtempSync(join(replicas, "clear-"));
          yield* Effect.scoped(
            Effect.flatMap(
              openReplica(seeded, recordedDriver(directory).driver),
              (replica) => replica.connection.refresh,
            ),
          );
          changeFile(
            directory,
            "update itemIndexMeta set value = 0 where key = 'tokenizer'",
          );
          const stale = fileItemState(directory);
          const answer = yield* Effect.scoped(
            Effect.flatMap(
              openReplica(seeded, recordedDriver(directory).driver, {
                syncOnOpen: false,
              }),
              (replica) =>
                Effect.flip(
                  replica.search.search({
                    libraryIDs: [1],
                    query: "ritual",
                    limit: 5,
                  }),
                ),
            ),
          );
          expect(answer).toMatchObject({
            _tag: "SearchIndexBuilding",
            done: 0,
            total: stale.rows.length,
          });
          expect(fileItemState(directory)).toEqual(stale);
          const stopped = yield* Deferred.make<void>();
          yield* Effect.scoped(
            Effect.gen(function* () {
              const replica = yield* openReplica(
                seeded,
                recordedDriver(directory).driver,
                {
                  syncOnOpen: false,
                  betweenSlices: Effect.andThen(
                    Deferred.succeed(stopped, undefined),
                    Effect.never,
                  ),
                },
              );
              yield* Effect.forkChild(replica.connection.refresh, {
                startImmediately: true,
              });
              yield* Deferred.await(stopped);
            }),
          );
          const between = fileItemState(directory);
          expect({
            versions: between.versions,
            indexes: between.indexes.length,
            queue: between.queue,
          }).toEqual({
            versions: stale.versions,
            indexes: stale.indexes.length - 1,
            queue: [],
          });
          const requests = seeded.api.requests.length;
          yield* Effect.scoped(
            Effect.flatMap(
              openReplica(seeded, recordedDriver(directory).driver, {
                syncOnOpen: false,
              }),
              (replica) => replica.connection.refresh,
            ),
          );
          const sent = seeded.api.requests.slice(requests);
          const fresh = mkdtempSync(join(replicas, "clear-fresh-"));
          yield* Effect.scoped(
            Effect.flatMap(
              openReplica(seeded, recordedDriver(fresh).driver),
              (replica) => replica.connection.refresh,
            ),
          );
          const built = fileItemState(directory);
          const expected = fileItemState(fresh);
          expect({
            items: sent.filter(
              (request) => request.query.itemKey !== undefined,
            ),
            versions: built.versions,
            indexes: built.indexes,
            queue: built.queue,
            rows: built.rows,
          }).toEqual({
            items: [],
            versions: expected.versions,
            indexes: expected.indexes,
            queue: [],
            rows: expected.rows,
          });
        }),
    );

    it.effect(
      "clears one part of an old item index in each step, so that no step drops both the texts and the records of the replica",
      () =>
        Effect.gen(function* () {
          const seeded = seededApi(matchRuleSeed(papers(30)), ACCOUNT);
          const directory = mkdtempSync(join(replicas, "clear-parts-"));
          yield* Effect.scoped(
            Effect.flatMap(
              openReplica(seeded, recordedDriver(directory).driver),
              (replica) => replica.connection.refresh,
            ),
          );
          changeFile(
            directory,
            "update itemIndexMeta set value = 0 where key = 'tokenizer'",
          );
          const parts: {
            keyIndexes: number;
            texts: number;
            records: number;
          }[] = [];
          yield* Effect.scoped(
            Effect.gen(function* () {
              const { driver, served } = servedDriver(directory);
              const count = (text: string) =>
                Number(served().db.get<{ n: number }>(text)!.n);
              const read = Effect.sync(() =>
                parts.push({
                  keyIndexes: count(
                    "select count(*) as n from sqlite_master where type = 'index' and tbl_name = 'itemIndexItems' and sql is not null",
                  ),
                  texts: count("select count(*) as n from itemIndex"),
                  records: count("select count(*) as n from itemIndexItems"),
                }),
              );
              const replica = yield* openReplica(seeded, driver, {
                syncOnOpen: false,
                betweenSlices: read,
              });
              yield* read;
              yield* replica.connection.refresh;
            }),
          );
          const dropped = parts.slice(1).map((now, step) => {
            const before = parts[step]!;
            return (
              Math.max(before.keyIndexes - now.keyIndexes, 0) +
              Number(before.texts > 0 && now.texts === 0) +
              Number(before.records > 0 && now.records === 0)
            );
          });
          expect(dropped.filter((count) => count > 0)).toEqual([
            1, 1, 1, 1, 1, 1,
          ]);
        }),
    );

    it.effect(
      "marks a unit index of another tokenizer version as old with one row at the first open of the replica, and writes no row at the next open",
      () =>
        Effect.gen(function* () {
          const seeded = seededApi(matchRuleSeed(papers(12)), ACCOUNT);
          const directory = mkdtempSync(join(replicas, "unit-mark-"));
          yield* Effect.scoped(
            Effect.flatMap(
              openReplica(seeded, recordedDriver(directory).driver),
              (replica) => replica.connection.refresh,
            ),
          );
          const rowsWrittenAtOpen = Effect.scoped(
            Effect.gen(function* () {
              const { driver, served } = servedDriver(directory, {
                version: 2,
              });
              yield* openReplica(seeded, driver, { syncOnOpen: false });
              return served().changes();
            }),
          );
          expect([yield* rowsWrittenAtOpen, yield* rowsWrittenAtOpen]).toEqual([
            1, 0,
          ]);
        }),
    );

    it.effect(
      "goes on with the item index from its queue after a close in the middle of its build, and keeps the changes of a sync that edits, trashes and deletes items while the queue holds items",
      () =>
        Effect.gen(function* () {
          const seeded = seededApi(matchRuleSeed(papers(700)), ACCOUNT);
          const library = seeded.api.library({ type: "user", id: 42 });
          const directory = mkdtempSync(join(replicas, "item-queue-"));
          yield* Effect.scoped(
            Effect.flatMap(
              openReplica(seeded, recordedDriver(directory).driver),
              (replica) => replica.connection.refresh,
            ),
          );
          changeFile(
            directory,
            "update itemIndexMeta set value = 0 where key = 'index'",
          );
          const stopped = yield* Deferred.make<void>();
          yield* Effect.scoped(
            Effect.gen(function* () {
              let status: Effect.Effect<SearchIndexState> = Effect.never;
              const replica = yield* openReplica(
                seeded,
                recordedDriver(directory).driver,
                {
                  syncOnOpen: false,
                  betweenSlices: Effect.flatMap(
                    Effect.suspend(() => status),
                    (now) =>
                      now._tag === "Building" && now.done > 0
                        ? Effect.andThen(
                            Deferred.succeed(stopped, undefined),
                            Effect.never,
                          )
                        : Effect.void,
                  ),
                },
              );
              status = replica.status;
              yield* Effect.forkChild(replica.connection.refresh, {
                startImmediately: true,
              });
              yield* Deferred.await(stopped);
            }),
          );
          const left = readFile(directory, (rows) => {
            const [row] =
              rows(`select (select count(*) from itemIndexItems) as done,
              (select count(*) from itemIndexPending) as pending,
              (select i.key from itemIndexPending as p join items as i on i.itemID = p.itemID
                order by p.itemID limit 1) as next`);
            return {
              done: Number(row!["done"]),
              pending: Number(row!["pending"]),
              next: String(row!["next"]),
            };
          });
          expect({
            done: left.done > 0,
            pending: left.pending > 0,
          }).toEqual({ done: true, pending: true });
          changeFile(directory, REFUSE(left.next));
          library.updateItem(keyOf(1001), {
            title: "Quetzalcoatl and the archive",
          });
          library.updateItem(keyOf(1600), {
            title: "Quetzalcoatl in the queue",
          });
          library.trashItem(keyOf(1002));
          library.trashItem(keyOf(1610));
          library.deleteItem(keyOf(1003));
          library.deleteItem(keyOf(1620));
          library.putItem({
            key: "NEWITEM2",
            itemType: "journalArticle",
            title: "Quetzalcoatl in the harbour",
            creators: [],
          });
          const atApply: { queued: number; status: string }[] = [];
          const services = yield* Effect.context();
          let status: Effect.Effect<{ readonly _tag: string }> | undefined;
          const reopened = yield* Effect.scoped(
            Effect.gen(function* () {
              const { driver, served } = servedDriver(directory);
              const replica = yield* openReplica(seeded, driver, {
                syncOnOpen: false,
                observer: {
                  staged: () => undefined,
                  applied: () =>
                    void atApply.push({
                      queued: Number(
                        served().db.get<{ n: number }>(
                          "select count(*) as n from itemIndexPending",
                        )!.n,
                      ),
                      status: Effect.runSyncWith(services)(status!)._tag,
                    }),
                },
              });
              status = replica.status;
              const opened = yield* replica.status;
              yield* replica.connection.refresh;
              return {
                opened,
                status: yield* replica.status,
                keys: (yield* replica.keys("quetzalcoatl")).toSorted(),
                results: yield* allResults(replica),
              };
            }),
          );
          const fresh = mkdtempSync(join(replicas, "item-queue-fresh-"));
          const expected = yield* Effect.scoped(
            Effect.flatMap(
              openReplica(seeded, recordedDriver(fresh).driver),
              (replica) =>
                Effect.andThen(replica.connection.refresh, allResults(replica)),
            ),
          );
          expect(
            atApply.map(({ queued, status }) => ({
              queued: queued > 0,
              status,
            })),
          ).toEqual([{ queued: true, status: "Incomplete" }]);
          expect(reopened).toEqual({
            opened: {
              _tag: "Building",
              done: left.done,
              total: left.done + left.pending,
            },
            status: { _tag: "Ready", updating: false },
            keys: [keyOf(1001), keyOf(1600), "NEWITEM2"].toSorted(),
            results: expected,
          });
          expect(fileItemState(directory).rows).toEqual(
            fileItemState(fresh).rows,
          );
        }),
      120_000,
    );

    it.effect(
      "fails a first sync when one item cannot enter the index, serves no replica, and the next sync finishes the index and finds it",
      () =>
        Effect.gen(function* () {
          const seeded = seededApi(matchRuleSeed(papers(12)), ACCOUNT);
          const directory = mkdtempSync(join(replicas, "refused-"));
          const refused = keyOf(1003);
          yield* Effect.scoped(
            Effect.gen(function* () {
              const replica = yield* openReplica(
                seeded,
                recordedDriver(directory, { refusedKey: refused }).driver,
              );
              yield* Effect.flip(replica.connection.refresh);
              const status = yield* replica.status;
              expect(status).toEqual({ _tag: "Idle" });
            }),
          );
          yield* Effect.scoped(
            Effect.gen(function* () {
              const replica = yield* openReplica(
                seeded,
                recordedDriver(directory).driver,
              );
              yield* replica.connection.refresh;
              yield* replica.built;
              const status = yield* replica.status;
              expect(status).toEqual({
                _tag: "Ready",
                updating: false,
              });
              const keys = yield* replica.keys(refused);
              expect(keys).toEqual([refused]);
              const allResultsResult = yield* allResults(replica);
              const freshResultsResult = yield* freshResults(seeded);
              expect(allResultsResult).toEqual(freshResultsResult);
            }),
          );
        }).pipe(Effect.scoped),
    );

    it.effect(
      "finishes a first sync that began under another tokenizer version with no Ready while the item index holds the tokens of that version, then builds the index again in place",
      () =>
        Effect.gen(function* () {
          const typographic = {
            ...papers(1)[0]!,
            key: keyOf(1100),
            title: "Why we don‘t trust self–report scales",
            citationKey: "typographic",
          } satisfies MatchRulePaper;
          const seeded = seededApi(
            matchRuleSeed([...papers(12), typographic]),
            ACCOUNT,
          );
          const directory = mkdtempSync(join(replicas, "other-tokenizer-"));
          yield* Effect.scoped(
            Effect.flatMap(
              openReplica(
                seeded,
                recordedDriver(directory, { refusedKey: keyOf(1003) }).driver,
              ),
              (replica) => Effect.flip(replica.connection.refresh),
            ),
          );
          readFile(directory, (rows) =>
            rows(`create table oldTokens as select rowid as id, title, shortTitle, creators, venue, year from itemIndex;
              drop table itemIndex;
              create virtual table itemIndex using fts5(title, shortTitle, creators, venue, year, tokenize = 'unicode61', prefix = '1 2');
              insert into itemIndex (rowid, title, shortTitle, creators, venue, year) select * from oldTokens;
              drop table oldTokens`),
          );
          const atApply: { status: string; tokenizer: number }[] = [];
          const states: string[] = [];
          const services = yield* Effect.context();
          let status: Effect.Effect<SearchIndexState> | undefined;
          const finished = yield* Effect.scoped(
            Effect.gen(function* () {
              const { driver, served } = servedDriver(directory, {
                version: 2,
              });
              const replica = yield* openReplica(seeded, driver, {
                syncOnOpen: false,
                observer: {
                  staged: () => undefined,
                  applied: () =>
                    void atApply.push({
                      status: Effect.runSyncWith(services)(status!)._tag,
                      tokenizer: Number(
                        served().db.get<{ value: number }>(
                          "select value from itemIndexMeta where key = 'tokenizer'",
                        )!.value,
                      ),
                    }),
                },
              });
              status = replica.status;
              const index = replica.connection.searchIndex!;
              yield* Effect.forkChild(
                Stream.runForEach(index.changes, (state) =>
                  Effect.sync(() => void states.push(state._tag)),
                ),
                { startImmediately: true },
              );
              yield* replica.connection.refresh;
              return {
                status: yield* replica.status,
                dont: yield* replica.keys("dont"),
                selfreport: yield* replica.keys("selfreport"),
              };
            }),
          );
          const fresh = mkdtempSync(join(replicas, "other-tokenizer-fresh-"));
          yield* Effect.scoped(
            Effect.flatMap(
              openReplica(seeded, recordedDriver(fresh, { version: 2 }).driver),
              (replica) => replica.connection.refresh,
            ),
          );
          const terms = (at: string) =>
            readFile(at, (rows) =>
              rows("select term, doc, cnt from itemIndexTerms order by term"),
            );
          expect(atApply.length).toBeGreaterThan(0);
          expect(atApply).toEqual(
            atApply.map(() => ({ status: "Idle", tokenizer: 1 })),
          );
          expect(
            states.filter((state, at) => state !== states[at - 1]),
          ).toEqual(["Building", "Ready"]);
          expect(finished).toEqual({
            status: { _tag: "Ready", updating: false },
            dont: [typographic.key],
            selfreport: [typographic.key],
          });
          expect(terms(directory)).toEqual(terms(fresh));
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
        const keys = yield* replica.keys("vanishing");
        expect(keys).toEqual([]);
        expect((yield* replica.results(changed))[0]).toEqual(title);
        const countResult = yield* replica.count(
          "select count(*) as n from itemIndexItems where itemID not in (select rowid from itemIndex)",
        );
        expect(countResult).toBe(0);
        yield* replica.connection.refresh;
        const vanishingKeys = yield* replica.keys("vanishing");
        expect(vanishingKeys).toEqual([changed]);
        const status = yield* replica.status;
        expect(status).toEqual({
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
          const group = publicGroup.group as WebApiGroup;
          seeded.api.addGroup(group).load({
            library: publicGroup.items[0]!.library as WebApiLibrary,
            group,
            collections: publicGroup.collections as WebApiCollection[],
            items: publicGroup.items as WebApiItem[],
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
          const keys = yield* replica.keys("zotero web api", [1, libraryID]);
          expect(keys).toContain("KC6WFG78");
          const countResult = yield* replica.count(indexed);
          expect(countResult).toBeGreaterThan(0);
          seeded.api.leaveGroup(group.id);
          yield* replica.connection.refresh;
          const leftGroupKeys = yield* replica.keys("zotero web api", [
            1,
            libraryID,
          ]);
          expect(leftGroupKeys).toEqual([]);
          const indexedAfterLeave = yield* replica.count(indexed);
          expect(indexedAfterLeave).toBe(0);
          const strayRows = yield* replica.count(
            "select (select count(*) from itemIndex) - (select count(*) from itemIndexItems) as n",
          );
          expect(strayRows).toBe(0);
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
        const keys = yield* replica.keys("glacail", [1]);
        expect(keys).toEqual([glacial.key]);
      }).pipe(Effect.scoped),
    );

    it.effect(
      "stores for each paper the Last Activity of a fresh computation after each change of a child",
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
          const replica = yield* openReplica(
            seeded,
            recordedDriver(mkdtempSync(join(replicas, "activity-"))).driver,
          );
          const activities = Effect.scoped(
            Effect.map(replica.connection.borrow, (db) => {
              const stored = db.all<{
                itemID: number;
                key: string;
                activity: number | null;
              }>("select itemID, key, activity from itemIndexItems");
              const fresh = new Map(
                computeLastActivity(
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
            { [first]: ms(2) },
          );
          yield* sync(
            () =>
              library.updateItem("NOTE0001", {
                note: "<p>Edited reading note</p>",
                dateModified: at(3),
              }),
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
            { [second]: ms(4) },
          );
          yield* sync(
            () =>
              library.updateItem("MARK0001", {
                annotationComment: "Edited comment",
                dateModified: at(5),
              }),
            { [second]: ms(5) },
          );
          yield* sync(() => library.trashItem("NOTE0001"), { [first]: added });
          yield* sync(() => library.restoreItem("NOTE0001"), {
            [first]: ms(3),
          });
          yield* sync(
            () =>
              library.updateItem("PDF00001", {
                lastRead: ms(6) / 1000,
              }),
            { [second]: ms(6) },
          );
          yield* sync(
            () => library.updateItem("PDF00001", { title: "Renamed paper" }),
            { [second]: ms(6) },
          );
          yield* sync(
            () =>
              library.putSetting(
                `lastRead_g${publicGroup.group.id}_GPDF0001`,
                ms(7) / 1000,
              ),
            { GPAPER01: ms(7) },
          );
          yield* sync(
            () => library.updateItem(third, { title: "Retitled ledger" }),
            { GPAPER01: ms(7) },
          );
          yield* sync(() => library.deleteItem("NOTE0001"), { [first]: added });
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
            { [second]: ms(11) },
          );
          yield* sync(() => library.deleteItem("MARK0002"), {
            [second]: ms(6),
          });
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
            { [first]: ms(12) },
          );
          yield* sync(() => library.deleteItem("PDF00003"), { [first]: added });
          yield* sync(
            () => library.updateItem("PDF00001", { parentItem: third }),
            { [second]: added, [third]: ms(6) },
          );
          yield* sync(() => library.trashItem("PDF00001"), { [third]: added });
          yield* sync(() => library.restoreItem("PDF00001"), {
            [third]: ms(6),
          });
          yield* sync(
            () => library.updateItem("PDF00001", { lastRead: ms(4) / 1000 }),
            { [third]: ms(5) },
          );
          yield* sync(() => library.trashItem("MARK0001"), { [third]: ms(4) });
          yield* sync(() => library.updateItem(third, { dateAdded: at(9) }), {
            [third]: ms(9),
          });
          yield* sync(() => {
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
          }, {});
        }).pipe(Effect.scoped),
    );

    it.effect(
      "orders items with the same key and date by the requested library order",
      () =>
        Effect.gen(function* () {
          const seeded = seededApi(matchRuleSeed(papers(3)), ACCOUNT);
          const group = publicGroup.group as WebApiGroup;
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
            const libraries = yield* replica.libraries(query, [libraryID, 1]);
            expect(libraries).toEqual([libraryID, 1]);
            const personalFirst = yield* replica.libraries(query, [
              1,
              libraryID,
            ]);
            expect(personalFirst).toEqual([1, libraryID]);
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
          const keys = yield* replica.keys("");
          expect(keys).toEqual([]);
          const [paper] = papers(1);
          seeded.api.library({ type: "user", id: 42 }).putItem({
            key: paper!.key,
            itemType: "journalArticle",
            title: paper!.title,
            creators: [],
          });
          yield* replica.connection.refresh;
          const emptyQueryKeys = yield* replica.keys("");
          expect(emptyQueryKeys).toEqual([paper!.key]);
        }).pipe(Effect.scoped),
    );
  },
);
