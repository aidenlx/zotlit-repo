import { it } from "@effect/vitest";
import { Context, Deferred, Effect, Exit, Fiber, Layer, Scope } from "effect";
import { describe, expect } from "vitest";

import { getItemsByKey } from "@zotlit/db";
import type { ZoteroDatabase } from "@zotlit/db";
import { closeState } from "@zotlit/db/replica";
import { replicaViolations } from "@zotlit/db/replica/invariants";
import type { ReplicaCheckOptions } from "@zotlit/db/replica/invariants";
import { cannotFail } from "@zotlit/shared/cannot-fail";
import { crossOriginFetch } from "@zotlit/web-library/fake-zotero-api";
import type { FakeRequest } from "@zotlit/web-library/fake-zotero-api";
import { READ_ALL_ACCESS } from "@zotlit/web-library/fake-zotero-api/scenario";

import { Connection } from "./connection.ts";
import { wasmReplicaDriver } from "./replica-driver-wasm.ts";
import type { ReplicaDriver } from "./replica-driver.ts";
import { WebLibrarySync } from "./web-api-source.ts";

import { fedReads, settlesOn } from "#__fixtures__/fed-reads.ts";
import { SEED } from "#__fixtures__/reads-seed.ts";
import {
  syntheticApi,
  syntheticLibrary,
} from "#__fixtures__/synthetic-library.ts";
import {
  keptEngine,
  loadMemoryEngine,
  loadSearchEngine,
  memoryWebApiSource,
  seededApi,
  webApiConfig,
} from "#__fixtures__/web-api.ts";
import { REPLICA_FILES } from "#contract/web-worker.ts";

const [REPLICA_FILE] = REPLICA_FILES;

const ACCOUNT = { userID: 42, username: "reader" } as const;
const OTHER_KEY = "otheraccountkey00000000c";
const NO_ACCESS_KEY = "noaccesskey0000000000000";
const DATES: Record<string, string> = {
  "en-US": "2020-01-02 01/02/2020",
  "en-GB": "2020-02-01 01/02/2020",
};
const other = (locale: string) => (locale === "en-US" ? "en-GB" : "en-US");

const storedDate = (client: ZoteroDatabase) =>
  client.get<{ value: string }>(
    `select v.value from items i
      join itemData d on d.itemID = i.itemID
      join fieldsCombined f on f.fieldID = d.fieldID
      join itemDataValues v on v.valueID = d.valueID
      where i.key = 'MAIN2345' and f.fieldName = 'date'`,
  )?.value;

const SEQUENCES = ["first build", "language rebuild"] as const;
type Sequence = (typeof SEQUENCES)[number];

type Step =
  | { readonly kind: "request"; readonly match: (r: FakeRequest) => boolean }
  | { readonly kind: "apply" }
  | { readonly kind: "committed" };

interface Cut {
  readonly name: string;
  readonly step: Step;
  readonly kept: Readonly<Record<Sequence, string | null>>;
}

const CUTS: readonly Cut[] = [
  {
    name: "before the key check answers",
    step: { kind: "request", match: (r) => r.path === "/keys/current" },
    kept: { "first build": null, "language rebuild": "en-US" },
  },
  {
    name: "before the group list answers",
    step: { kind: "request", match: (r) => r.path.endsWith("/groups") },
    kept: { "first build": null, "language rebuild": "en-US" },
  },
  {
    name: "before the first library download answers",
    step: { kind: "request", match: (r) => r.path.includes("/items") },
    kept: { "first build": null, "language rebuild": "en-US" },
  },
  {
    name: "inside the apply transaction",
    step: { kind: "apply" },
    kept: { "first build": null, "language rebuild": "en-US" },
  },
  {
    name: "after the commit",
    step: { kind: "committed" },
    kept: { "first build": "en-US", "language rebuild": "en-GB" },
  },
];

type RestartKey = "same" | "other account" | "same account, no library access";
interface Restart {
  readonly key: RestartKey;
  readonly consented: boolean;
  readonly changed: boolean;
}

const RESTARTS: readonly Omit<Restart, "changed">[] = [
  { key: "same", consented: true },
  { key: "same", consented: false },
  { key: "other account", consented: true },
  { key: "same account, no library access", consented: true },
];

const nameOf = ({ key, consented, changed }: Restart) =>
  `${key} key, ${consented ? "account 42 consented" : "no consented account"}, ${changed ? "changed" : "same"} language`;

const ROWS = SEQUENCES.flatMap((sequence) =>
  CUTS.map((cut) => [sequence, cut] as const),
).flatMap(([sequence, cut], state) =>
  RESTARTS.map((half, row) => {
    const restart = { ...half, changed: (state + row) % 2 === 1 };
    return [sequence, cut.name, nameOf(restart), cut, restart] as const;
  }),
);

const world = Effect.gen(function* () {
  const api = seededApi(SEED, ACCOUNT);
  api.api
    .library({ type: "user", id: 42 })
    .updateItem("MAIN2345", { date: "01/02/2020" });
  api.api.addKey(OTHER_KEY, READ_ALL_ACCESS, {
    userID: 99,
    username: "someone else",
  });
  api.api.addKey(NO_ACCESS_KEY, {}, ACCOUNT);
  const memoryEngine = yield* Effect.promise(() => loadMemoryEngine());
  const kept = keptEngine(memoryEngine);
  return { api, engine: Effect.succeed(kept.engine), sqlite: kept.engine };
});

const staging = (
  { sqlite }: Effect.Success<typeof world>,
  options?: ReplicaCheckOptions,
) =>
  Effect.sync(() =>
    REPLICA_FILES.filter((file) => sqlite.has(file)).flatMap((file) => {
      using client = sqlite.open({ file });
      return replicaViolations(client.db, options);
    }),
  );

const boot = (
  { api, engine }: Effect.Success<typeof world>,
  key: string,
  {
    zoteroLocale,
    betweenSlices = Effect.void,
    consented = true,
  }: {
    readonly zoteroLocale: string;
    readonly betweenSlices?: Effect.Effect<void>;
    readonly consented?: boolean;
  },
) =>
  Effect.gen(function* () {
    const scope = yield* Scope.make();
    const context = yield* Layer.buildWithScope(
      memoryWebApiSource(api, {
        holdBack: "50 millis",
        engine,
        initial: webApiConfig(key, {
          zoteroLocale,
          consentedUserID: consented ? 42 : undefined,
        }),
        slicing: { sliceMillis: 0 },
        betweenSlices,
      }),
      scope,
    );
    const connection = Context.get(context, Connection);
    return {
      connection,
      sync: Context.get(context, WebLibrarySync),
      reads: yield* fedReads(connection, scope),
      crash: Scope.close(scope, Exit.void),
    };
  });

const readable = (worker: Effect.Success<ReturnType<typeof boot>>) =>
  Effect.gen(function* () {
    const status = yield* worker.sync.status;
    yield* settlesOn(worker.reads, status.state);
    if (status.state !== "ready") return null;
    const date = yield* Effect.scoped(
      Effect.map(worker.connection.borrow, (client) => storedDate(client)),
    );
    return { date, marker: status.zoteroLocale };
  });

const runSequence = (
  sequence: Sequence,
  cut: Step,
  state: Effect.Success<typeof world>,
) =>
  Effect.gen(function* () {
    const { api } = state;
    let start = "en-US";
    if (sequence === "language rebuild") {
      const built = yield* boot(state, api.key, { zoteroLocale: "en-US" });
      yield* built.connection.refresh;
      yield* built.crash;
      start = "en-GB";
    }
    const applying = Deferred.makeUnsafe<void>();
    const release =
      cut.kind === "request" ? api.api.hold(cut.match) : () => undefined;
    const before = api.api.requests.length;
    const worker = yield* boot(state, api.key, {
      zoteroLocale: start,
      betweenSlices:
        cut.kind === "apply"
          ? Effect.andThen(
              Deferred.succeed(applying, undefined),
              cannotFail(
                "The test stops the app inside the apply transaction",
                "the app stops inside the apply transaction",
              ),
            )
          : Effect.void,
    });
    if (cut.kind === "request")
      yield* Effect.promise(() =>
        api.api.until((fake) => fake.requests.slice(before).some(cut.match)),
      );
    if (cut.kind === "apply") {
      yield* Deferred.await(applying);
      yield* Effect.exit(worker.connection.refresh);
    }
    if (cut.kind === "committed") yield* worker.connection.refresh;
    yield* worker.crash;
    release();
    return start;
  });

describe("crash points of the Web API source (P1: no account's data is deleted and no other account is downloaded without consent; P2: a committed replica's dates follow the language it records, and converge to the configured one)", () => {
  it.effect.each(ROWS)(
    "%s, stopped %s, restarted with the %s",
    ([sequence, _cutName, _restartName, cut, restart]) =>
      Effect.gen(function* () {
        const state = yield* world;
        const { api } = state;
        const started = yield* runSequence(sequence, cut.step, state);
        const stagingResult = yield* staging(state);
        expect(stagingResult).toEqual([]);
        const kept = cut.kept[sequence];
        const language = restart.changed ? other(started) : started;
        const key = {
          same: api.key,
          "other account": OTHER_KEY,
          "same account, no library access": NO_ACCESS_KEY,
        }[restart.key];
        const allowed = restart.consented && restart.key === "same";

        const before = api.api.requests.length;
        const restarted = yield* boot(state, key, {
          zoteroLocale: language,
          consented: restart.consented,
        });
        yield* Effect.ignore(restarted.connection.refresh);
        const served = yield* readable(restarted);
        const after = yield* restarted.sync.status;
        yield* restarted.crash;

        if (served !== null)
          expect(served.date).toBe(DATES[served.marker ?? "missing"]);
        if (allowed) {
          expect(after.problem).toBeNull();
          expect(served).toEqual({ date: DATES[language], marker: language });
        } else {
          expect(served).toEqual(
            kept === null ? null : { date: DATES[kept], marker: kept },
          );
          if (restart.key === "other account")
            expect(
              api.api.requests
                .slice(before)
                .filter((request) => request.path !== "/keys/current"),
            ).toEqual([]);
        }

        const converged = yield* boot(state, api.key, {
          zoteroLocale: language,
        });
        yield* converged.connection.refresh;
        const readableResult = yield* readable(converged);
        expect(readableResult).toEqual({
          date: DATES[language],
          marker: language,
        });
        yield* converged.crash;
        const completeViolations = yield* staging(state, { complete: true });
        expect(completeViolations).toEqual([]);
      }),
  );
});

it.effect(
  "downloads nothing with no consented account: it verifies the key and reports its account",
  () =>
    Effect.gen(function* () {
      const state = yield* world;
      const scope = yield* Scope.make();
      const context = yield* Layer.buildWithScope(
        memoryWebApiSource(state.api, {
          holdBack: "50 millis",
          engine: state.engine,
          initial: webApiConfig(state.api.key, { consentedUserID: undefined }),
        }),
        scope,
      );
      yield* Context.get(context, Connection).refresh;
      const status = yield* Context.get(context, WebLibrarySync).status;
      expect(status).toMatchObject({
        unconsentedUserID: 42,
        problem: null,
      });
      expect(
        state.api.api.requests.filter(
          (request) => request.path !== "/keys/current",
        ),
      ).toEqual([]);
      yield* Scope.close(scope, Exit.void);
    }),
);

describe("a switch to another account", () => {
  const SECOND = { userID: 99, username: "someone else" } as const;

  const twoAccounts = Effect.gen(function* () {
    const first = seededApi(SEED, ACCOUNT);
    const second = seededApi(SEED, SECOND);
    second.api
      .library({ type: "user", id: 99 })
      .updateItem("MAIN2345", { title: "Second Account Study" });
    const fetch = crossOriginFetch((url, init) => {
      const request = new Request(url, init);
      const key = request.headers.get("Zotero-API-Key") ?? "";
      return (second.api.keys.has(key) ? second : first).api.handle(request);
    });
    const memoryEngine = yield* Effect.promise(() => loadMemoryEngine());
    return { first, second, fetch, sqlite: keptEngine(memoryEngine).engine };
  });
  type TwoAccounts = Effect.Success<typeof twoAccounts>;

  const start = (
    two: TwoAccounts,
    account: "first" | "second",
    {
      zoteroLocale,
      betweenSlices = Effect.void,
    }: {
      readonly zoteroLocale: string;
      readonly betweenSlices?: Effect.Effect<void>;
    },
  ) =>
    Effect.gen(function* () {
      const api = two[account];
      const scope = yield* Scope.make();
      const context = yield* Layer.buildWithScope(
        memoryWebApiSource(
          { ...api, fetch: two.fetch },
          {
            holdBack: "50 millis",
            engine: Effect.succeed(two.sqlite),
            initial: webApiConfig(api.key, {
              zoteroLocale,
              consentedUserID: account === "first" ? 42 : 99,
            }),
            slicing: { sliceMillis: 0 },
            betweenSlices,
          },
        ),
        scope,
      );
      const connection = Context.get(context, Connection);
      return {
        connection,
        sync: Context.get(context, WebLibrarySync),
        reads: yield* fedReads(connection, scope),
        crash: Scope.close(scope, Exit.void),
      };
    });

  it.effect(
    "lists none of the first account's libraries while the second account downloads, and serves none of its items after a stop inside that download",
    () =>
      Effect.gen(function* () {
        const two = yield* twoAccounts;
        const first = yield* start(two, "first", { zoteroLocale: "en-US" });
        yield* first.connection.refresh;
        yield* first.crash;

        const downloads = (request: FakeRequest) =>
          request.path.includes("/items");
        const release = two.second.api.hold(downloads);
        const switching = yield* start(two, "second", {
          zoteroLocale: "en-US",
        });
        const refreshing = yield* Effect.forkChild(
          switching.connection.refresh,
        );
        yield* Effect.promise(() =>
          two.second.api.until((fake) => fake.requests.some(downloads)),
        );
        const downloading = yield* switching.sync.status;
        expect(downloading).toMatchObject({ state: "loading", libraries: [] });
        yield* switching.crash;
        yield* Fiber.interrupt(refreshing);
        release();

        const releaseKey = two.second.api.hold(
          (request) => request.path === "/keys/current",
        );
        const restarted = yield* start(two, "second", {
          zoteroLocale: "en-US",
        });
        const served = yield* readable(restarted);
        expect(served).toBeNull();
        yield* restarted.crash;
        releaseKey();
      }),
  );

  it.effect(
    "starts a language rebuild afresh over a rebuild file that another account left, and serves the consented account's items",
    () =>
      Effect.gen(function* () {
        const two = yield* twoAccounts;
        const first = yield* start(two, "first", { zoteroLocale: "en-US" });
        yield* first.connection.refresh;
        yield* first.crash;
        const applying = Deferred.makeUnsafe<void>();
        const stopped = yield* start(two, "first", {
          zoteroLocale: "en-GB",
          betweenSlices: Effect.andThen(
            Deferred.succeed(applying, undefined),
            cannotFail(
              "The test stops the app inside the close of the rebuild",
              "the app stops inside the close of the rebuild",
            ),
          ),
        });
        const rebuilding = yield* Effect.forkChild(
          Effect.exit(stopped.connection.refresh),
        );
        yield* Deferred.await(applying);
        yield* stopped.crash;
        yield* Fiber.interrupt(rebuilding);
        const [, buildFile] = REPLICA_FILES;
        const leftover = (() => {
          using database = two.sqlite.open({ file: buildFile });
          return database.export();
        })();

        const second = yield* start(two, "second", { zoteroLocale: "en-US" });
        yield* second.connection.refresh;
        yield* second.crash;
        (() => {
          using database = two.sqlite.open({ file: buildFile });
          database.import(leftover);
        })();

        const rebuilt = yield* start(two, "second", { zoteroLocale: "en-GB" });
        yield* rebuilt.connection.refresh;
        const title = yield* Effect.scoped(
          Effect.map(
            rebuilt.connection.borrow,
            (client) =>
              (
                getItemsByKey(client, ["MAIN2345"], { libraryID: 1 })[0]
                  ?.fields as { readonly title?: string } | undefined
              )?.title,
          ),
        );
        expect(title).toBe("Second Account Study");
        yield* rebuilt.crash;
      }),
  );
});

describe("a language rebuild stopped inside its close", () => {
  it.effect(
    "keeps the served replica readable when the resumed close of the second file fails, and swaps at the next sync",
    () =>
      Effect.gen(function* () {
        const api = seededApi(SEED, ACCOUNT);
        api.api
          .library({ type: "user", id: 42 })
          .updateItem("MAIN2345", { date: "01/02/2020" });
        const searchEngine = yield* Effect.promise(() => loadSearchEngine());
        const kept = keptEngine(searchEngine);
        const sqlite = kept.engine;
        let stopping = false;
        let full = false;
        const driver = (): ReplicaDriver => {
          const inner = wasmReplicaDriver(sqlite, { tokenizerVersion: 1 });
          return {
            ...inner,
            open: (file) => {
              const handle = inner.open(file);
              if (file !== REPLICA_FILES[1]) return handle;
              return {
                ...handle,
                get db() {
                  return handle.db;
                },
                commitApply: () => {
                  if (full) throw new Error("database or disk is full");
                  handle.commitApply();
                },
              };
            },
          };
        };
        let slices = 0;
        const start = (zoteroLocale: string) =>
          Effect.gen(function* () {
            const scope = yield* Scope.make();
            const context = yield* Layer.buildWithScope(
              memoryWebApiSource(api, {
                holdBack: "50 millis",
                driver: Effect.sync(driver),
                initial: webApiConfig(api.key, {
                  zoteroLocale,
                  consentedUserID: 42,
                }),
                slicing: { sliceMillis: 0 },
                betweenSlices: Effect.suspend(() =>
                  stopping && ++slices === 4
                    ? cannotFail(
                        "The test stops the app inside the close",
                        "the app stops inside the close",
                      )
                    : Effect.void,
                ),
              }),
              scope,
            );
            const connection = Context.get(context, Connection);
            return {
              connection,
              sync: Context.get(context, WebLibrarySync),
              reads: yield* fedReads(connection, scope),
              crash: Scope.close(scope, Exit.void),
            };
          });
        const built = yield* start("en-US");
        yield* built.connection.refresh;
        yield* built.crash;

        stopping = true;
        const stopped = yield* start("en-GB");
        yield* Effect.exit(stopped.connection.refresh);
        yield* stopped.crash;
        stopping = false;
        expect(
          (() => {
            using client = sqlite.open({ file: REPLICA_FILES[1] });
            return closeState(client.db);
          })(),
        ).toBe("started");

        full = true;
        const failing = yield* start("en-GB");
        yield* Effect.exit(failing.connection.refresh);
        const status = yield* failing.sync.status;
        expect(status).toMatchObject({
          state: "ready",
          zoteroLocale: "en-US",
          problem: { _tag: "storage" },
        });
        const borrowResult = yield* Effect.scoped(
          Effect.map(failing.connection.borrow, (client) => storedDate(client)),
        );
        expect(borrowResult).toBe(DATES["en-US"]);
        full = false;
        yield* failing.connection.refresh;
        const refreshedStatus = yield* failing.sync.status;
        expect(refreshedStatus).toMatchObject({
          state: "ready",
          zoteroLocale: "en-GB",
          problem: null,
        });
        const enGbDate = yield* Effect.scoped(
          Effect.map(failing.connection.borrow, (client) => storedDate(client)),
        );
        expect(enGbDate).toBe(DATES["en-GB"]);
        yield* failing.crash;
      }),
    60_000,
  );
});

describe("a language rebuild stopped inside its download", () => {
  it.effect(
    "requests at the next sync only the items that no committed wave of the second file holds, and ends with the rows of a fresh build",
    () =>
      Effect.gen(function* () {
        const api = syntheticApi(syntheticLibrary(1_000), ACCOUNT);
        const memoryEngine = yield* Effect.promise(() => loadMemoryEngine());
        const kept = keptEngine(memoryEngine);
        let staged = 0;
        let watching = false;
        const staging = Deferred.makeUnsafe<void>();
        const start = (zoteroLocale: string) =>
          Effect.gen(function* () {
            const scope = yield* Scope.make();
            const context = yield* Layer.buildWithScope(
              memoryWebApiSource(api, {
                engine: Effect.succeed(kept.engine),
                initial: webApiConfig(api.key, {
                  zoteroLocale,
                  consentedUserID: 42,
                }),
                observer: {
                  staged: (writes) => {
                    if (watching && writes.changes >= 100 && ++staged === 2)
                      Deferred.doneUnsafe(staging, Exit.void);
                  },
                  applied: () => undefined,
                },
              }),
              scope,
            );
            return {
              connection: Context.get(context, Connection),
              crash: Scope.close(scope, Exit.void),
            };
          });
        const itemKeys = (from: number) =>
          api.api.requests
            .slice(from)
            .flatMap((request) => request.query.itemKey?.split(",") ?? []);
        const rows = (file: string) => {
          using client = kept.engine.open({ file });
          return client.db.all<{ key: string; version: number }>(
            "select key, version from items order by key",
          );
        };

        const built = yield* start("en-US");
        yield* built.connection.refresh;
        yield* built.crash;

        watching = true;
        let asked = 0;
        const release = api.api.hold(
          (request) => request.query.itemKey !== undefined && ++asked > 6,
        );
        const stopped = yield* start("en-GB");
        const refreshing = yield* Effect.forkChild(stopped.connection.refresh);
        yield* Deferred.await(staging);
        yield* stopped.crash;
        yield* Fiber.interrupt(refreshing);
        release();
        const committed = rows(REPLICA_FILES[1]).map((row) => row.key);
        const total = rows(REPLICA_FILES[0]).length;
        expect(committed.length).toBeGreaterThan(0);
        expect(committed.length).toBeLessThan(total);

        const before = api.api.requests.length;
        const resumed = yield* start("en-GB");
        yield* resumed.connection.refresh;
        yield* resumed.crash;
        const requested = new Set(itemKeys(before));
        expect(committed.filter((key) => requested.has(key))).toEqual([]);
        expect(requested.size).toBe(total - committed.length);
        expect(REPLICA_FILES.filter((file) => kept.engine.has(file))).toEqual([
          REPLICA_FILES[1],
        ]);
        const rebuilt = rows(REPLICA_FILES[1]);

        const reloadedEngine = yield* Effect.promise(() => loadMemoryEngine());
        const fresh = keptEngine(reloadedEngine);
        const scope = yield* Scope.make();
        const context = yield* Layer.buildWithScope(
          memoryWebApiSource(api, {
            engine: Effect.succeed(fresh.engine),
            initial: webApiConfig(api.key, {
              zoteroLocale: "en-GB",
              consentedUserID: 42,
            }),
          }),
          scope,
        );
        yield* Context.get(context, Connection).refresh;
        yield* Scope.close(scope, Exit.void);
        using client = fresh.engine.open({ file: REPLICA_FILES[0] });
        expect(rebuilt).toEqual(
          client.db.all("select key, version from items order by key"),
        );
      }),
    60_000,
  );
});

describe("a first build stopped after each commit of its close (D38)", () => {
  const PERSONAL_ONLY = {
    user: READ_ALL_ACCESS.user,
    groups: {},
  } as const;
  const WITHOUT_NOTES = {
    user: { ...READ_ALL_ACCESS.user, notes: false },
    groups: READ_ALL_ACCESS.groups,
  } as const;

  const searchWorld = Effect.gen(function* () {
    const api = seededApi(SEED, ACCOUNT);
    const searchEngine = yield* Effect.promise(() => loadSearchEngine());
    const kept = keptEngine(searchEngine);
    return { api, engine: Effect.succeed(kept.engine), sqlite: kept.engine };
  });
  type SearchWorld = Effect.Success<typeof searchWorld>;

  const start = (
    { api, sqlite }: SearchWorld,
    betweenSlices: Effect.Effect<void> = Effect.void,
  ) =>
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      const context = yield* Layer.buildWithScope(
        memoryWebApiSource(api, {
          holdBack: "50 millis",
          driver: Effect.succeed(
            wasmReplicaDriver(sqlite, { tokenizerVersion: 1 }),
          ),
          initial: webApiConfig(api.key, { consentedUserID: 42 }),
          slicing: { sliceMillis: 0 },
          betweenSlices,
        }),
        scope,
      );
      const connection = Context.get(context, Connection);
      return {
        connection,
        sync: Context.get(context, WebLibrarySync),
        reads: yield* fedReads(connection, scope),
        crash: Scope.close(scope, Exit.void),
      };
    });

  const facts = ({ sqlite }: SearchWorld) =>
    Effect.sync(() => {
      using client = sqlite.open({ file: REPLICA_FILE });
      const { db } = client;
      const search = db.get<{ n: number }>(
        "select count(*) as n from sqlite_schema where name = 'itemIndexItems'",
      )!.n;
      return {
        close: closeState(db),
        items: db.all<{ libraryID: number; key: string; version: number }>(
          "select libraryID, key, version from items order by libraryID, key",
        ),
        notes: db.get<{ n: number }>(
          "select count(*) as n from itemNotes join items using (itemID) where libraryID = 1",
        )!.n,
        search:
          Number(search) === 0
            ? null
            : db.all<{ libraryID: number; key: string }>(
                "select libraryID, key from itemIndexItems order by libraryID, key",
              ),
      };
    });

  const served = (worker: Effect.Success<ReturnType<typeof start>>) =>
    Effect.gen(function* () {
      const status = yield* worker.sync.status;
      yield* settlesOn(worker.reads, status.state);
      return status.state === "ready";
    });

  const stoppedAt = (step: number) =>
    Effect.gen(function* () {
      const state = yield* searchWorld;
      let calls = 0;
      const worker = yield* start(
        state,
        Effect.suspend(() =>
          ++calls === step
            ? cannotFail(
                "The test stops the app after a step of the close",
                "the app stops after a step of the close",
              )
            : Effect.void,
        ),
      );
      yield* Effect.exit(worker.connection.refresh);
      yield* worker.crash;
      return state;
    });

  it.effect(
    "finishes the close without serving it, and serves the file only after the later sync of the same run reconciled the key's libraries and note access",
    () =>
      Effect.gen(function* () {
        const whole = yield* searchWorld;
        let steps = 0;
        const plain = yield* start(
          whole,
          Effect.sync(() => {
            steps++;
          }),
        );
        yield* plain.connection.refresh;
        const servedResult = yield* served(plain);
        expect(servedResult).toBe(true);
        yield* plain.crash;
        const reference = yield* facts(whole);
        expect(reference.close).toBe("none");
        expect(reference.search).not.toBeNull();
        expect(reference.notes).toBeGreaterThan(0);
        expect(steps).toBeGreaterThan(3);

        const states = new Map<string, number>();
        for (let step = 1; step <= steps; step++) {
          const stoppedAtResult = yield* stoppedAt(step);
          const persisted = yield* facts(stoppedAtResult);
          if (persisted.close === "started")
            states.set(JSON.stringify(persisted), step);
        }
        expect(states.size).toBeGreaterThan(1);
        for (const step of states.values()) {
          const resumed = yield* stoppedAt(step);
          const worker = yield* start(resumed);
          yield* worker.connection.refresh;
          const servedResult = yield* served(worker);
          expect(servedResult, `plain resume after step ${step}`).toBe(true);
          yield* worker.crash;
          const factsResult = yield* facts(resumed);
          expect(factsResult, `plain resume after step ${step}`).toEqual(
            reference,
          );
          const stagingResult = yield* staging(resumed, { complete: true });
          expect(stagingResult).toEqual([]);

          const lostGroup = yield* stoppedAt(step);
          lostGroup.api.api.addKey(lostGroup.api.key, PERSONAL_ONLY, ACCOUNT);
          const personal = yield* start(lostGroup);
          yield* personal.connection.refresh;
          const personalServed = yield* served(personal);
          expect(personalServed).toBe(true);
          yield* personal.crash;
          const only = (rows: readonly { libraryID: number }[] | null) =>
            rows?.filter((row) => Number(row.libraryID) === 1);
          const afterGroup = yield* facts(lostGroup);
          expect(afterGroup.items, `lost group after step ${step}`).toEqual(
            only(reference.items),
          );
          expect(afterGroup.search, `lost group after step ${step}`).toEqual(
            only(reference.search),
          );
          const groupViolations = yield* staging(lostGroup, { complete: true });
          expect(groupViolations).toEqual([]);

          const lostNotes = yield* stoppedAt(step);
          lostNotes.api.api.addKey(lostNotes.api.key, WITHOUT_NOTES, ACCOUNT);
          lostNotes.api.api.inject({
            match: (request) => request.path === "/users/42/settings",
            answer: { status: 400, body: "Bad request" },
            times: 1,
          });
          const failing = yield* start(lostNotes);
          yield* Effect.exit(failing.connection.refresh);
          const failingServed = yield* served(failing);
          expect(failingServed, `lost notes after step ${step}`).toBe(false);
          yield* failing.crash;
          const recovered = yield* start(lostNotes);
          yield* recovered.connection.refresh;
          const recoveredServed = yield* served(recovered);
          expect(recoveredServed).toBe(true);
          yield* recovered.crash;
          expect((yield* facts(lostNotes)).notes).toBe(0);
          const notesViolations = yield* staging(lostNotes, { complete: true });
          expect(notesViolations).toEqual([]);

          const stopping = yield* stoppedAt(step);
          const release = stopping.api.api.hold(
            (request) => request.path === "/users/42/settings",
          );
          const before = stopping.api.api.requests.length;
          const held = yield* start(stopping);
          const refreshing = yield* Effect.forkChild(held.connection.refresh);
          yield* Effect.promise(() =>
            stopping.api.api.until((fake) =>
              fake.requests
                .slice(before)
                .some((request) => request.path === "/users/42/settings"),
            ),
          );
          const status = yield* held.sync.status;
          const sync = yield* held.sync.stopSync(status.syncId ?? Number.NaN);
          expect(sync, `a stop in the later sync after step ${step}`).toBe(
            true,
          );
          release();
          const refreshingResult = yield* Fiber.await(refreshing);
          expect(Exit.isFailure(refreshingResult)).toBe(true);
          const heldServed = yield* served(held);
          expect(heldServed).toBe(false);
          yield* held.crash;
          const converged = yield* start(stopping);
          yield* converged.connection.refresh;
          const convergedServed = yield* served(converged);
          expect(convergedServed).toBe(true);
          yield* converged.crash;
          const stoppingFacts = yield* facts(stopping);
          expect(stoppingFacts).toEqual(reference);
        }
      }),
    120_000,
  );
});
