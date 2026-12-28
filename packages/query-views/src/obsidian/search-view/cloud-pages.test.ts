import { assert, it } from "@effect/vitest";
import type { Duration } from "effect";
import { Effect, Fiber, PubSub, Stream } from "effect";
import { TestClock } from "effect/testing";

import type { CloudPages } from "@zotlit/item-query/cloud-pages";
import type { CloudTextProblem } from "@zotlit/obsidian-kit/cloud-pdf-texts.ts";
import { CloudTextRefused } from "@zotlit/obsidian-kit/cloud-pdf-texts.ts";

import type { CloudPageStatus } from "./cloud-pages.ts";
import { makeCloudPageSearch } from "./cloud-pages.ts";

const READY: CloudPages = {
  pages: [],
  state: { _tag: "Ready", updating: false },
  cut: false,
};

const setup = Effect.fnUntraced(function* () {
  const cloud = {
    signedIn: true,
    syncId: "sync" as string | null,
    zotero: true,
    problem: null as CloudTextProblem | null,
    pages: READY,
    words: [] as string[],
    statusReads: 0,
  };
  const answer = <A>(value: () => A, problem = () => cloud.problem) =>
    Effect.suspend(() => {
      const refusal = problem();
      return refusal === null
        ? Effect.succeed(value())
        : Effect.fail(CloudTextRefused.make({ problem: refusal }));
    });
  const userReturns = yield* PubSub.unbounded<void>();
  const calls = {
    signedIn: Effect.sync(() => cloud.signedIn),
    signedInChanges: Stream.never,
    runningSyncId: answer(() => {
      cloud.statusReads += 1;
      return cloud.syncId;
    }).pipe(Effect.delay("200 millis")),
    zoteroConnected: answer(() => cloud.zotero),
    searchPages: (words: string) =>
      Effect.andThen(
        Effect.sync(() => cloud.words.push(words)),
        answer(
          () => cloud.pages,
          () => (cloud.zotero ? cloud.problem : "no-zotero"),
        ),
      ),
  } satisfies Parameters<typeof makeCloudPageSearch>[0];
  const { changes, search } = yield* makeCloudPageSearch(
    calls,
    Stream.fromPubSub(userReturns),
  );
  let now: CloudPageStatus = { state: null, revision: 0 };
  yield* Effect.forkScoped(
    Stream.runForEach(changes, (next) =>
      Effect.sync(() => {
        now = next;
      }),
    ),
  );
  const settle = TestClock.adjust("1 second");
  const pass = (time: Duration.Input) =>
    Effect.andThen(TestClock.adjust(time), settle);
  yield* settle;
  return {
    cloud,
    now: () => now,
    pass,
    userReturns: PubSub.publish(userReturns, undefined),
    search: Effect.fnUntraced(function* (words: string) {
      const found = yield* Effect.forkChild(search(words));
      yield* settle;
      return yield* Fiber.join(found);
    }),
  };
});

it.effect(
  "sends no words while the sync of the PDF texts is off or nobody is signed in",
  () =>
    Effect.gen(function* () {
      const { cloud, now, search } = yield* setup();
      cloud.signedIn = false;
      const unsigned = yield* search("memory");
      assert.isNull(unsigned);
      assert.isNull(now().state);
      cloud.signedIn = true;
      cloud.syncId = null;
      yield* search("memory");
      assert.deepStrictEqual(now().state, { _tag: "CloudOff" });
      assert.deepStrictEqual(cloud.words, []);
      cloud.syncId = "sync";
      yield* TestClock.adjust("1 minute");
      const found = yield* search("memory");
      assert.strictEqual(found, READY);
      assert.deepStrictEqual(now().state, { _tag: "CloudReady" });
    }),
);

it.effect(
  "sends no more words one minute after the sync goes off on the computer",
  () =>
    Effect.gen(function* () {
      const { cloud, now, pass, search } = yield* setup();
      yield* search("memory");
      assert.strictEqual(cloud.statusReads, 1);
      cloud.syncId = null;
      yield* pass("1 minute");
      const found = yield* search("recall");
      assert.deepStrictEqual(cloud.words, ["memory"]);
      assert.strictEqual(cloud.statusReads, 2);
      assert.isNull(found);
      assert.deepStrictEqual(now().state, { _tag: "CloudOff" });
    }),
);

it.effect(
  "says that the pages need a connection, and asks for a new search every 10 seconds until one works",
  () =>
    Effect.gen(function* () {
      const { cloud, now, pass, search } = yield* setup();
      const offline = { _tag: "CloudOffline" } as const;
      cloud.problem = "offline";
      yield* search("memory");
      assert.deepStrictEqual(now(), { state: offline, revision: 0 });
      yield* pass("10 seconds");
      assert.deepStrictEqual(now(), { state: offline, revision: 1 });
      cloud.problem = null;
      yield* search("memory");
      yield* pass("1 minute");
      assert.deepStrictEqual(now(), {
        state: { _tag: "CloudReady" },
        revision: 1,
      });
    }),
);

it.effect(
  "sees within 90 seconds, with no words sent, that the sync is on again, and asks for a new search",
  () =>
    Effect.gen(function* () {
      const { cloud, now, pass, search } = yield* setup();
      const off = { _tag: "CloudOff" } as const;
      cloud.syncId = null;
      yield* search("memory");
      yield* pass("1 minute");
      assert.deepStrictEqual(now(), { state: off, revision: 0 });
      cloud.syncId = "sync";
      yield* pass("89 seconds");
      assert.deepStrictEqual(now(), {
        state: { _tag: "CloudReady" },
        revision: 1,
      });
      assert.deepStrictEqual(cloud.words, []);
      yield* pass("5 minutes");
      assert.strictEqual(now().revision, 1);
    }),
);

it.effect(
  "says that the account needs Zotero, sends no more words, and asks for a new search within 90 seconds after Zotero is connected",
  () =>
    Effect.gen(function* () {
      const { cloud, now, pass, search } = yield* setup();
      const noZotero = { _tag: "CloudNoZotero" } as const;
      cloud.zotero = false;
      yield* search("memory");
      yield* pass("5 minutes");
      const found = yield* search("recall");
      assert.isNull(found);
      assert.deepStrictEqual(now(), { state: noZotero, revision: 0 });
      assert.deepStrictEqual(cloud.words, ["memory"]);
      cloud.zotero = true;
      yield* pass("89 seconds");
      assert.deepStrictEqual(now(), {
        state: { _tag: "CloudReady" },
        revision: 1,
      });
      yield* search("recall");
      assert.deepStrictEqual(cloud.words, ["memory", "recall"]);
    }),
);

it.effect(
  "asks for a new search soon after the person turns the sync on or connects Zotero and comes back",
  () =>
    Effect.gen(function* () {
      const { cloud, now, pass, search, userReturns } = yield* setup();
      const ready = { _tag: "CloudReady" } as const;
      cloud.syncId = null;
      yield* search("memory");
      yield* pass("3 seconds");
      cloud.syncId = "sync";
      yield* userReturns;
      yield* pass("1 second");
      const afterOff = now();

      cloud.zotero = false;
      yield* search("memory");
      yield* pass("20 seconds");
      cloud.zotero = true;
      yield* userReturns;
      yield* pass("1 second");

      assert.deepStrictEqual(
        [afterOff, now()],
        [
          { state: ready, revision: 1 },
          { state: ready, revision: 2 },
        ],
      );
    }),
);

it.effect(
  "says that the sync is off after Zotero is connected again, when the sync ended with the earlier connection",
  () =>
    Effect.gen(function* () {
      const { cloud, now, pass, search } = yield* setup();
      cloud.zotero = false;
      yield* search("memory");
      cloud.syncId = null;
      yield* pass("5 minutes");
      assert.deepStrictEqual(now().state, { _tag: "CloudNoZotero" });
      cloud.zotero = true;
      yield* pass("89 seconds");
      assert.deepStrictEqual(now(), {
        state: { _tag: "CloudOff" },
        revision: 0,
      });
    }),
);

it.effect("gives the progress while ZotLit Cloud prepares the texts", () =>
  Effect.gen(function* () {
    const { cloud, now, search } = yield* setup();
    const state = { _tag: "Building", done: 3, total: 9 } as const;
    cloud.pages = { ...READY, state };
    const found = yield* search("memory");
    assert.deepStrictEqual(found?.state, state);
    assert.deepStrictEqual(now().state, {
      _tag: "CloudPreparing",
      done: 3,
      total: 9,
    });
  }),
);

it.effect(
  "answers the last words again from their pages for one minute, or until ZotLit Cloud refuses a search",
  () =>
    Effect.gen(function* () {
      const { cloud, pass, search } = yield* setup();
      yield* search("memory");
      const again = yield* search("memory");
      assert.strictEqual(again, READY);
      assert.deepStrictEqual(cloud.words, ["memory"]);
      yield* pass("1 minute");
      yield* search("memory");
      assert.deepStrictEqual(cloud.words, ["memory", "memory"]);
      cloud.problem = "offline";
      yield* search("recall");
      cloud.problem = null;
      yield* search("memory");
      assert.deepStrictEqual(cloud.words, [
        "memory",
        "memory",
        "recall",
        "memory",
      ]);
    }),
);
