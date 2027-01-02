import { it } from "@effect/vitest";
import { DateTime, Deferred, Effect, Exit, Fiber, Layer, Ref } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";

import { layerFakeFetch } from "@zotlit/plugin-kernel/__fixtures__/fake-fetch.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";

import {
  databaseOf,
  layerDatabaseReads,
} from "./__fixtures__/database-reads.ts";
import type { ZoteroConnection } from "./connection.ts";
import type { LastReadConnect } from "./last-reads.ts";
import { LastReads, layerLastReads } from "./last-reads.ts";
import { connectLocal } from "./local.ts";

import {
  ATTACHMENT_KEY,
  localApiClient,
  NOW,
  rootOk,
  SERVER_ID,
  unreachable,
  writeAccepted,
} from "#obsidian/zotero-local-api/__fixtures__/zotero-local-api.ts";

const NOW_SECONDS = 1789573941;
const USER_ID = 42;
const GROUP_FILE = `${ATTACHMENT_KEY}g7`;
const READ = { attachmentKey: GROUP_FILE, instant: NOW, serverID: SERVER_ID };

const openReads = Effect.fnUntraced(function* (
  connect: LastReadConnect,
  snapshot: ReturnType<typeof databaseOf> = databaseOf({
    userID: USER_ID,
    localUserKey: null,
    serverID: SERVER_ID,
  }),
) {
  const services = yield* Layer.build(
    layerLastReads(connect).pipe(
      Layer.provide([
        layerDatabaseReads(snapshot),
        layerFakeFetch(() => {
          throw new Error("A connection of this test sends no request");
        }),
      ]),
    ),
  );
  return yield* LastReads.pipe(Effect.provideContext(services));
});

const zoteroWith = Effect.fnUntraced(function* (
  given: Partial<ZoteroConnection> = {},
  { overlap = false }: { overlap?: boolean } = {},
) {
  const held = yield* Ref.make({ value: 0, version: 0 });
  const asked: string[] = [];
  const reply = <Answer>(answer: Answer) => ({ answer, pauseMs: null });
  const zotero = stubService<ZoteroConnection>("ZoteroConnection", {
    target: SERVER_ID,
    writesMyLibrary: Effect.succeed(true),
    readSetting: () => {
      asked.push("read");
      return Effect.gen(function* () {
        const now = yield* Ref.get(held);
        if (overlap) yield* Effect.yieldNow;
        return reply({ kind: "setting" as const, ...now });
      });
    },
    writeSetting: (_name, { value, version }) => {
      asked.push("write");
      return Effect.gen(function* () {
        if (overlap && (value as number) === NOW_SECONDS)
          yield* Effect.yieldNow;
        yield* Ref.set(held, { value: value as number, version: version + 1 });
        return reply({ kind: "written" as const });
      });
    },
    ...given,
  });
  const value = Effect.map(Ref.get(held), (now) => now.value);
  return { connect: Effect.succeed(zotero), asked, value };
});

it.effect.each([
  {
    name: "cannot write to My Library",
    given: { writesMyLibrary: Effect.succeed(false) },
  },
  { name: "is of another database", given: { target: "OtherZotero1" } },
])("asks nothing of a Zotero that $name", ({ given }) =>
  Effect.gen(function* () {
    const zotero = yield* zoteroWith(given);
    const { record } = yield* openReads(zotero.connect);
    yield* record(READ);
    expect(zotero.asked).toEqual([]);
  }),
);

it.effect("asks no Zotero about a read of a file of another database", () =>
  Effect.gen(function* () {
    const zotero = yield* zoteroWith();
    const { record } = yield* openReads(zotero.connect);
    yield* record({ ...READ, serverID: "OtherZotero1" });
    yield* record({ ...READ, serverID: null });
    expect(zotero.asked).toEqual([]);
  }),
);

it.effect("drops a read for which there is no Zotero, and keeps none", () =>
  Effect.gen(function* () {
    const zotero = yield* zoteroWith();
    let isOpen = false;
    const connect = Effect.flatMap(zotero.connect, (now) =>
      Effect.sync(() => (isOpen ? now : null)),
    );
    const { record } = yield* openReads(connect);
    yield* record(READ);
    isOpen = true;
    yield* TestClock.adjust("1 hour");
    expect(zotero.asked).toEqual([]);
  }),
);

it.effect("sends nothing until the pause that Zotero asked for ends", () =>
  Effect.gen(function* () {
    const held = { kind: "setting", value: null, version: 0 } as const;
    const pauses = [30_000, null];
    const zotero = yield* zoteroWith({
      readSetting: () =>
        Effect.sync(() => ({ answer: held, pauseMs: pauses.shift() ?? null })),
    });
    const { record } = yield* openReads(zotero.connect);
    yield* record(READ);
    yield* TestClock.adjust("29 seconds");
    yield* record(READ);
    expect(pauses).toHaveLength(1);
    expect(zotero.asked).toEqual([]);
    yield* TestClock.adjust("1 second");
    yield* record(READ);
    expect(zotero.asked).toEqual(["write"]);
  }),
);

it.effect("keeps the later one of two reads that overlap", () =>
  Effect.gen(function* () {
    const zotero = yield* zoteroWith({}, { overlap: true });
    const { record } = yield* openReads(zotero.connect);
    const later = DateTime.add(NOW, { seconds: 30 });
    yield* Effect.all([record({ ...READ, instant: later }), record(READ)], {
      concurrency: "unbounded",
    });
    const value = yield* zotero.value;
    expect(value).toBe(NOW_SECONDS + 30);
  }),
);

it.effect(
  "gives up a read that Zotero does not answer, and takes the next read",
  () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const silent = yield* zoteroWith({
        readSetting: () =>
          Effect.andThen(Deferred.succeed(started, undefined), Effect.never),
      });
      const zotero = yield* zoteroWith();
      let connect = silent.connect;
      const { record } = yield* openReads(Effect.suspend(() => connect));
      const first = yield* Effect.forkChild(record(READ));
      yield* Deferred.await(started);
      connect = zotero.connect;
      const second = yield* Effect.forkChild(record(READ));
      yield* TestClock.adjust("1 minute");
      yield* Fiber.join(first);
      yield* Fiber.join(second);
      const value = yield* zotero.value;
      expect(value).toBe(NOW_SECONDS);
    }),
);

it.effect("contains a crash of the database or of the write", () =>
  Effect.gen(function* () {
    const crash = cannotFail("The test crashes", new Error("keychain locked"));
    const zotero = yield* zoteroWith({ writeSetting: () => crash });
    const noDatabase = yield* openReads(zotero.connect, crash);
    yield* noDatabase.record(READ);
    expect(zotero.asked).toEqual([]);
    const { record } = yield* openReads(zotero.connect);
    yield* record(READ);
    expect(zotero.asked).toEqual(["read"]);
  }),
);

it.effect("lets an interrupt through", () =>
  Effect.gen(function* () {
    const { record } = yield* openReads(Effect.interrupt);
    const exit = yield* Effect.exit(record(READ));
    expect(Exit.hasInterrupts(exit)).toBe(true);
  }),
);

it.each([
  { name: "before the first answer of Zotero", probed: false },
  { name: "after Zotero started later than Obsidian", probed: true },
])("writes a read one time $name", async ({ probed }) => {
  let root: () => Response = unreachable;
  const puts: unknown[] = [];
  const { service, bridge, disposable } = await localApiClient(
    {
      root: () => root(),
      setting: ({ method, body }) => {
        if (method === "GET")
          return new Response("Setting not found", { status: 404 });
        puts.push(JSON.parse(body!));
        return writeAccepted();
      },
    },
    { key: "remembered-key" },
  );
  await using _owned = disposable;
  if (probed) await bridge.runPromise(service.probe);
  root = rootOk;
  await bridge.runPromise(
    Effect.scoped(
      Effect.flatMap(openReads(connectLocal(service)), ({ record }) =>
        record(READ),
      ),
    ),
  );
  expect(puts).toEqual([
    { lastRead_g7_RGRPDF24: { value: NOW_SECONDS, version: 0 } },
  ]);
});
