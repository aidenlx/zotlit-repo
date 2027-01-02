import { it } from "@effect/vitest";
import { DateTime, Effect, Exit, Layer } from "effect";
import { TestClock } from "effect/testing";
import { expect, vi } from "vitest";

import { getZoteroDatabaseIdentity } from "@zotlit/db";
import { createReplica } from "@zotlit/db/replica";
import { openNodeReplica } from "@zotlit/db/replica/parity-pair";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { AbortError } from "@zotlit/plugin-kernel/abort-error.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type { ZoteroReadsApi } from "@zotlit/zotero-reads/client/service.ts";

import {
  ATTACHMENT_KEY,
  localApiClient,
  NOW,
  rootOk,
  SERVER_ID,
  keyRejected,
  unreachable,
  writeAccepted,
  serverChanged,
} from "./__fixtures__/zotero-local-api.ts";
import { writeReadUse } from "./last-read.ts";
import { ZoteroLocalApi } from "./service.ts";

function attachment(lastRead?: number) {
  return new Response(
    JSON.stringify({
      key: ATTACHMENT_KEY,
      version: 7,
      library: { type: "user", id: 0 },
      data: {
        key: ATTACHMENT_KEY,
        version: 7,
        itemType: "attachment",
        ...(lastRead === undefined ? {} : { lastRead }),
      },
    }),
    { headers: rootOk().headers },
  );
}

it("writes the exact read instant with the attachment object version and source precondition", async () => {
  const { service, bridge, requests, disposable } = await localApiClient(
    { item: () => attachment() },
    { key: "remembered-key" },
  );
  await using _owned = disposable;
  await bridge.runPromise(service.probe);
  await bridge.runPromise(
    service.writeLastRead(ATTACHMENT_KEY, SERVER_ID, NOW),
  );
  expect(requests.map(({ method, url }) => [method, url.pathname])).toEqual([
    ["GET", "/api/"],
    ["GET", "/api/users/0/items/RGRPDF24"],
    ["PATCH", "/api/users/0/items/RGRPDF24"],
  ]);
  expect(JSON.parse(requests[2]!.body!)).toEqual({
    version: 7,
    lastRead: 1789573941,
  });
  expect(requests[2]!.headers.get("zotero-server-id")).toBe(SERVER_ID);
  expect(requests[2]!.headers.get("zotero-api-key")).toBe("remembered-key");
});

it.each([keyRejected, unreachable])(
  "forgets the key when Zotero rejects it in a read write, and keeps it when Zotero is closed",
  async (write) => {
    const { service, bridge, credentials, disposable } = await localApiClient(
      { item: () => attachment(), write: () => write() },
      { key: "remembered-key" },
    );
    await using _owned = disposable;
    await bridge.runPromise(service.probe);
    await bridge.runPromise(
      service.writeLastRead(ATTACHMENT_KEY, SERVER_ID, NOW),
    );
    expect(credentials.record?.key).toBe(
      write === keyRejected ? undefined : "remembered-key",
    );
  },
);

it.each([
  {
    name: "group",
    key: `${ATTACHMENT_KEY}g42`,
    serverID: SERVER_ID,
    authorized: true,
    probe: true,
  },
  {
    name: "database-only",
    key: ATTACHMENT_KEY,
    serverID: "different-db",
    authorized: true,
    probe: true,
  },
  {
    name: "unauthorized",
    key: ATTACHMENT_KEY,
    serverID: SERVER_ID,
    authorized: false,
    probe: true,
  },
  {
    name: "unprobed",
    key: ATTACHMENT_KEY,
    serverID: SERVER_ID,
    authorized: true,
    probe: false,
  },
])(
  "skips $name without a data request or authorization dialog",
  async ({ key, serverID, authorized, probe }) => {
    const { service, bridge, requests, disposable } = await localApiClient(
      { item: () => attachment() },
      authorized ? { key: "remembered-key" } : {},
    );
    await using _owned = disposable;
    if (probe) await bridge.runPromise(service.probe);
    const count = requests.length;
    await bridge.runPromise(service.writeLastRead(key, serverID, NOW));
    expect(requests).toHaveLength(count);
  },
);

it("does not write after a source change while reading the attachment", async () => {
  const read = Promise.withResolvers<Response>();
  let serverID = SERVER_ID;
  const { service, bridge, requests, disposable } = await localApiClient(
    {
      item: () => read.promise,
      root: () => rootOk({ "Zotero-Server-ID": serverID }),
    },
    { key: "remembered-key" },
  );
  await using _owned = disposable;
  await bridge.runPromise(service.probe);
  const writing = bridge.runPromise(
    service.writeLastRead(ATTACHMENT_KEY, SERVER_ID, NOW),
  );
  serverID = "BBBBBBBBBBBB";
  await bridge.runPromise(service.probe);
  read.resolve(attachment());
  await writing;
  expect(requests.filter(({ method }) => method === "PATCH")).toEqual([]);
});

it("adopts a source discovered by a rejected background write", async () => {
  let serverID = SERVER_ID;
  const { service, bridge, disposable } = await localApiClient(
    {
      item: () => attachment(),
      root: () => rootOk({ "Zotero-Server-ID": serverID }),
      write: () => {
        serverID = "BBBBBBBBBBBB";
        return serverChanged();
      },
    },
    { key: "remembered-key" },
  );
  await using _owned = disposable;
  await bridge.runPromise(service.probe);
  await bridge.runPromise(
    service.writeLastRead(ATTACHMENT_KEY, SERVER_ID, NOW),
  );
  expect(bridge.runSync(service.state)).toMatchObject({
    kind: "available",
    source: { serverID: "BBBBBBBBBBBB" },
  });
});

it("skips a remembered key removed since the probe before any data request", async () => {
  const { service, bridge, requests, credentials, disposable } =
    await localApiClient(
      { item: () => attachment() },
      { key: "remembered-key" },
    );
  await using _owned = disposable;
  await bridge.runPromise(service.probe);
  await credentials.forget();
  await bridge.runPromise(
    service.writeLastRead(ATTACHMENT_KEY, SERVER_ID, NOW),
  );
  expect(requests).toHaveLength(1);
  expect(bridge.runSync(service.state)).toMatchObject({ authorized: false });
});

it("keeps a newer Zotero read when an older Use finishes later", async () => {
  const { service, bridge, requests, disposable } = await localApiClient(
    { item: () => attachment(1789574000) },
    { key: "remembered-key" },
  );
  await using _owned = disposable;
  await bridge.runPromise(service.probe);
  await bridge.runPromise(
    service.writeLastRead(ATTACHMENT_KEY, SERVER_ID, NOW),
  );
  expect(requests.filter(({ method }) => method === "PATCH")).toEqual([]);
});

it("leaves a closed Zotero alone after an unavailable probe", async () => {
  const { service, bridge, requests, disposable } = await localApiClient(
    { root: unreachable },
    { key: "remembered-key" },
  );
  await using _owned = disposable;
  await bridge.runPromise(service.probe);
  await bridge.runPromise(
    service.writeLastRead(ATTACHMENT_KEY, SERVER_ID, NOW),
  );
  expect(requests).toHaveLength(1);
});

it("keeps the newest read when two writes overlap at the same object version", async () => {
  const firstWrite = Promise.withResolvers<void>();
  const firstStarted = Promise.withResolvers<void>();
  let stored = 0;
  const { service, bridge, disposable } = await localApiClient(
    {
      item: () => attachment(stored),
      write: async ({ body }) => {
        const { lastRead } = JSON.parse(body!) as { lastRead: number };
        if (lastRead === 1789573941) {
          firstStarted.resolve();
          await firstWrite.promise;
        }
        stored = lastRead;
        return writeAccepted();
      },
    },
    { key: "remembered-key" },
  );
  await using _owned = disposable;
  await bridge.runPromise(service.probe);
  const older = bridge.runPromise(
    service.writeLastRead(ATTACHMENT_KEY, SERVER_ID, NOW),
  );
  await firstStarted.promise;
  const newer = bridge.runPromise(
    service.writeLastRead(
      ATTACHMENT_KEY,
      SERVER_ID,
      DateTime.add(NOW, { seconds: 30 }),
    ),
  );
  firstWrite.resolve();
  await Promise.all([older, newer]);
  expect(stored).toBe(1789573971);
});

it("does not send a read after the client is disposed", async () => {
  const { service, bridge, requests, disposable } = await localApiClient(
    { item: () => attachment() },
    { key: "remembered-key" },
  );
  await bridge.runPromise(service.probe);
  await disposable[Symbol.asyncDispose]();
  await bridge.runPromise(
    service.writeLastRead(ATTACHMENT_KEY, SERVER_ID, NOW),
  );
  expect(requests).toHaveLength(1);
});

it("interrupts a read write-back in flight when the client is disposed", async () => {
  const read = Promise.withResolvers<Response>();
  const { service, bridge, requests, requested, disposable } =
    await localApiClient(
      { item: () => read.promise },
      { key: "remembered-key" },
    );
  await bridge.runPromise(service.probe);
  const writing = bridge.runPromise(
    service.writeLastRead(ATTACHMENT_KEY, SERVER_ID, NOW),
  );
  await requested((all) => all.length === 2);

  await disposable[Symbol.asyncDispose]();
  await expect(writing).rejects.toBeInstanceOf(AbortError);
  read.resolve(attachment());

  expect(requests.filter(({ method }) => method === "PATCH")).toEqual([]);
});

it("gives up a read write-back that outlasts the probe deadline", async () => {
  const read = Promise.withResolvers<Response>();
  const { service, bridge, requests, requested, runtime, disposable } =
    await localApiClient(
      { item: () => read.promise },
      { key: "remembered-key" },
    );
  await using _owned = disposable;
  await bridge.runPromise(service.probe);
  const writing = bridge.runPromise(
    service.writeLastRead(ATTACHMENT_KEY, SERVER_ID, NOW),
  );
  await requested((all) => all.length === 2);

  await runtime.runPromise(TestClock.adjust("5 seconds"));
  await writing;
  read.resolve(attachment());

  expect(requests.filter(({ method }) => method === "PATCH")).toEqual([]);
});

it("lets the caller see a defect of the write-back", async () => {
  const { service, bridge, credentials, disposable } = await localApiClient(
    { item: () => attachment() },
    { key: "remembered-key" },
  );
  await using _owned = disposable;
  await bridge.runPromise(service.probe);
  credentials.read.mockRejectedValueOnce(new Error("keychain locked"));

  await expect(
    bridge.runPromise(service.writeLastRead(ATTACHMENT_KEY, SERVER_ID, NOW)),
  ).rejects.toMatchObject({
    message:
      "The write authorization store answers a keychain refusal as no key",
    cause: { cause: new Error("keychain locked") },
  });
});

const AVAILABLE = {
  kind: "available",
  source: { kind: "zotero-local-api", serverID: SERVER_ID },
  authorized: true,
} as const;

function readUseServices({
  state = AVAILABLE,
  databaseServerID = SERVER_ID,
  snapshot,
  writeLastRead = vi.fn(() => Effect.void),
  service,
}: {
  state?: Effect.Success<ZoteroLocalApi["Service"]["state"]>;
  databaseServerID?: string | null;
  snapshot?: ZoteroReads["Service"]["snapshot"];
  writeLastRead?: ZoteroLocalApi["Service"]["writeLastRead"];
  service?: ZoteroLocalApi["Service"];
} = {}) {
  const snapshots = vi.fn();
  const reads = Layer.mock(ZoteroReads, {
    reads: stubService<ZoteroReadsApi>("Reads", {}),
    snapshot:
      snapshot ??
      Effect.sync(() => {
        snapshots();
        return Object.assign(
          stubService<Effect.Success<ZoteroReads["Service"]["snapshot"]>>(
            "ZoteroReadsSnapshot",
            {},
          ),
          {
            DatabaseIdentity: () =>
              Effect.succeed({ serverID: databaseServerID }),
          },
        );
      }),
  });
  const api = service
    ? Layer.succeed(ZoteroLocalApi, service)
    : Layer.mock(ZoteroLocalApi, {
        state: Effect.succeed(state),
        probe: Effect.void,
        writeLastRead,
      });
  const run = (target: Parameters<typeof writeReadUse>[0]) =>
    writeReadUse(target).pipe(Effect.provide([reads, api]));
  return { run, snapshots, writeLastRead };
}

it.effect(
  "writes the read against the database that resolved its Attachment",
  () =>
    Effect.gen(function* () {
      const { run, writeLastRead } = readUseServices();
      yield* run({
        attachmentKey: ATTACHMENT_KEY,
        instant: NOW,
        serverID: SERVER_ID,
      });
      expect(writeLastRead).toHaveBeenCalledWith(
        ATTACHMENT_KEY,
        SERVER_ID,
        NOW,
      );
    }),
);

it.each([
  { name: "before the first answer of Zotero", probed: false },
  { name: "after Zotero started later than Obsidian", probed: true },
])("writes a read one time $name", async ({ probed }) => {
  let root: () => Response = unreachable;
  const { service, bridge, requests, disposable } = await localApiClient(
    { root: () => root(), item: () => attachment() },
    { key: "remembered-key" },
  );
  await using _owned = disposable;
  if (probed) await bridge.runPromise(service.probe);
  root = rootOk;
  const { run } = readUseServices({ service });
  await bridge.runPromise(
    run({
      attachmentKey: ATTACHMENT_KEY,
      instant: NOW,
      serverID: SERVER_ID,
    }),
  );
  expect(
    requests
      .filter(({ method }) => method === "PATCH")
      .map(({ body }) => JSON.parse(body!) as unknown),
  ).toEqual([{ version: 7, lastRead: 1789573941 }]);
});

it.each([
  { name: "Zotero is closed", root: unreachable, asked: ["/api/"] },
  { name: "Zotero gave no write permission", key: null, asked: ["/api/"] },
  { name: "the read is of the online library", serverID: null, asked: [] },
])(
  "sends no read when $name",
  async ({
    root = rootOk,
    key = "remembered-key",
    serverID = SERVER_ID,
    asked,
  }) => {
    const { service, bridge, requests, disposable } = await localApiClient(
      { root, item: () => attachment() },
      key === null ? {} : { key },
    );
    await using _owned = disposable;
    const { run } = readUseServices({ service, databaseServerID: serverID });
    await bridge.runPromise(
      run({
        attachmentKey: ATTACHMENT_KEY,
        instant: NOW,
        serverID,
      }),
    );
    expect(requests.map(({ url }) => url.pathname)).toEqual(asked);
  },
);

it.effect.each([
  { name: "a group Attachment", key: `${ATTACHMENT_KEY}g42` },
  {
    name: "an unavailable Local API",
    state: { kind: "unavailable", failure: { kind: "unreachable" } } as const,
  },
  { name: "no authorization", state: { ...AVAILABLE, authorized: false } },
  { name: "another resolved database", serverID: "BBBBBBBBBBBB" },
])(
  "skips $name before it reads the database",
  ({ key = ATTACHMENT_KEY, state, serverID = SERVER_ID }) =>
    Effect.gen(function* () {
      const { run, snapshots, writeLastRead } = readUseServices({ state });
      yield* run({ attachmentKey: key, instant: NOW, serverID });
      expect(snapshots).not.toHaveBeenCalled();
      expect(writeLastRead).not.toHaveBeenCalled();
    }),
);

it.effect.each([null, "BBBBBBBBBBBB"])(
  "skips a database whose server identity is %s",
  (databaseServerID) =>
    Effect.gen(function* () {
      const { run, snapshots, writeLastRead } = readUseServices({
        databaseServerID,
      });
      yield* run({
        attachmentKey: ATTACHMENT_KEY,
        instant: NOW,
        serverID: SERVER_ID,
      });
      expect(snapshots).toHaveBeenCalledOnce();
      expect(writeLastRead).not.toHaveBeenCalled();
    }),
);

it.effect("contains a database failure without delaying local reading", () =>
  Effect.gen(function* () {
    const { run, writeLastRead } = readUseServices({
      snapshot: cannotFail(
        "The test closes the database",
        new Error("closed database"),
      ),
    });
    yield* run({
      attachmentKey: ATTACHMENT_KEY,
      instant: NOW,
      serverID: SERVER_ID,
    });
    expect(writeLastRead).not.toHaveBeenCalled();
  }),
);

it.effect("contains a write-back that fails", () =>
  Effect.gen(function* () {
    const { run } = readUseServices({
      writeLastRead: () =>
        cannotFail(
          "The test makes the write-back crash",
          new Error("keychain locked"),
        ),
    });
    const exit = yield* Effect.exit(
      run({ attachmentKey: ATTACHMENT_KEY, instant: NOW, serverID: SERVER_ID }),
    );
    expect(exit._tag).toBe("Success");
  }),
);

it.effect("lets an interrupt of the write-back through", () =>
  Effect.gen(function* () {
    const { run } = readUseServices({
      writeLastRead: () => Effect.interrupt,
    });
    const exit = yield* Effect.exit(
      run({ attachmentKey: ATTACHMENT_KEY, instant: NOW, serverID: SERVER_ID }),
    );
    expect(Exit.hasInterrupts(exit)).toBe(true);
  }),
);

it.effect(
  "sends no Local API write for a read of the online library, because its replica names no Local API server",
  () =>
    Effect.gen(function* () {
      const replica = yield* Effect.acquireRelease(
        Effect.sync(() => openNodeReplica()),
        (client) => Effect.sync(() => client.close()),
      );
      createReplica(replica.db);
      const { serverID } = getZoteroDatabaseIdentity(replica.db);
      expect(serverID).toBeNull();
      const { run, writeLastRead } = readUseServices({
        databaseServerID: serverID,
      });
      yield* run({ attachmentKey: ATTACHMENT_KEY, instant: NOW, serverID });
      yield* run({
        attachmentKey: ATTACHMENT_KEY,
        instant: NOW,
        serverID: SERVER_ID,
      });
      expect(writeLastRead).not.toHaveBeenCalled();
    }).pipe(Effect.scoped),
);
