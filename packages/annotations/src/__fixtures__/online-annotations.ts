import { Effect, Layer, PubSub, Stream } from "effect";
import { expect } from "vitest";

import { createFixtureSchema } from "@zotlit/db-testing";
import { createClient } from "@zotlit/db/__fixtures__/client";
import type { NodeDatabaseClient } from "@zotlit/db/client/node";
import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { effectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { buildRuntime } from "@zotlit/plugin-kernel/effect-layer.ts";
import {
  inProcessReadsService,
  sharedClientOpener,
} from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type { ZoteroReadsEvent } from "@zotlit/zotero-reads/client/service.ts";
import { DbUnavailable } from "@zotlit/zotero-reads/contract/rpc.ts";

import {
  FIXTURE_ROWS,
  moveToGroup,
  nextChangeOf,
} from "./annotation-repository.ts";
import type { GroupLibrary } from "./annotation-repository.ts";

import type { UnsentAnnotation } from "#core/unsent-annotation/model.ts";
import type { UnsentStore } from "#core/unsent-annotation/store.ts";
import type { EditingCapability } from "#obsidian/annotation-repository/capability.ts";
import { layerOnlineAnnotationRepository } from "#obsidian/annotation-repository/online/service.ts";
import {
  layerUnsentAnnotations,
  UnsentAnnotations,
} from "#obsidian/annotation-repository/online/unsent-annotations.ts";
import { AnnotationRepository } from "#obsidian/annotation-repository/service.ts";

export const USER_ID = 42;

export function deviceDisk(seed: readonly UnsentAnnotation[] = []) {
  const records = new Map<string, UnsentAnnotation>();
  const idOf = (userID: number, key: string) => `${userID}/${key}`;
  for (const record of seed) records.set(idOf(record.userID, record.key), record);
  const disk = {
    full: false,
    records: () => [...records.values()],
    open: async (): Promise<UnsentStore> => {
      const write = async (change: () => void) => {
        if (disk.full) throw new Error("The disk is full");
        change();
      };
      return {
        all: async () => structuredClone([...records.values()]),
        put: (record) =>
          write(() =>
            records.set(
              idOf(record.userID, record.key),
              structuredClone(record),
            ),
          ),
        remove: (userID, key) =>
          write(() => records.delete(idOf(userID, key))),
        [Symbol.dispose]() {},
      };
    },
  };
  return disk;
}

function replicaRows(stack: AsyncDisposableStack, group?: GroupLibrary) {
  const client: NodeDatabaseClient = createClient(":memory:");
  stack.defer(() => client.sqlite.close());
  createFixtureSchema(client.sqlite);
  client.sqlite.exec(FIXTURE_ROWS);
  client.sqlite.exec(
    `insert into version (schema, version) values ('userdata', 129), ('compatibility', 9);
     insert into libraries (libraryID, type, version, clientVersion) values (1, 'user', 5, 5);
     update items set version = 5, clientVersion = 5;`,
  );
  if (group) moveToGroup(client, group);
  if (group?.userID === undefined)
    client.sqlite
      .prepare("insert into settings (setting, key, value) values ('account', 'userID', ?)")
      .run(USER_ID);
  return client;
}

export const onlineRepository = Effect.fnUntraced(function* (
  options: {
    readonly disk?: ReturnType<typeof deviceDisk>;
    readonly group?: GroupLibrary;
    readonly capability?: EditingCapability;
  } = {},
) {
  const { disk = deviceDisk(), group } = options;
  const stack = yield* Effect.acquireRelease(
    Effect.sync(() => new AsyncDisposableStack()),
    (held) => Effect.promise(() => held.disposeAsync()),
  );
  const client = replicaRows(stack, group);
  const source = stack.use(inProcessReadsService(sharedClientOpener(client)));
  const events = yield* PubSub.unbounded<ZoteroReadsEvent>();
  const access: { capability: EditingCapability; asked: number } = {
    capability: options.capability ?? { kind: "writable" },
    asked: 0,
  };
  const accessChanges = yield* PubSub.unbounded<void>();
  const notices = testNotifier();
  const reading: { rowsRead: Effect.Effect<void> } = { rowsRead: Effect.void };
  const reads = Layer.succeed(
    ZoteroReads,
    stubService<ZoteroReads["Service"]>("ZoteroReads", {
      snapshot: Effect.acquireDisposable(
        Effect.tryPromise({
          try: () => source.acquireRead(),
          catch: (cause) => DbUnavailable.make({ message: String(cause) }),
        }),
      ).pipe(
        Effect.map(({ reads: found }) => ({
          ...found,
          AnnotationsOfAttachments: ((input) =>
            Effect.tap(
              found.AnnotationsOfAttachments(input),
              () => reading.rowsRead,
            )) as typeof found.AnnotationsOfAttachments,
        })),
      ),
      events: Stream.fromPubSub(events),
    }),
  );
  const runtime = buildRuntime(
    layerOnlineAnnotationRepository({
      access: {
        capabilityOf: () => Effect.sync(() => access.capability),
        changes: Stream.fromPubSub(accessChanges),
        check: Effect.sync(() => {
          access.asked += 1;
        }),
      },
    }).pipe(
      Layer.provideMerge(layerUnsentAnnotations(disk.open)),
      Layer.provide([reads, notices.layer]),
    ),
    stack,
  );
  const services = yield* Effect.promise(() => runtime.context());
  const service = yield* AnnotationRepository.pipe(
    Effect.provideContext(services),
  );
  const unsent = yield* UnsentAnnotations.pipe(Effect.provideContext(services));

  const sync = Effect.fnUntraced(function* (version: number, sql?: string) {
    if (sql) client.sqlite.exec(sql);
    client.sqlite.exec(`update libraries set version = ${version}`);
    const announced = yield* nextChangeOf(service);
    yield* PubSub.publish(events, { _tag: "changed" });
    yield* announced;
  });
  return {
    service,
    unsent,
    disk,
    access,
    notices,
    reading,
    sync,
    bridge: effectBridge(runtime),
    close: Effect.promise(() => stack.disposeAsync()),
  };
});

export const expected = <A, E, R>(actual: Effect.Effect<A, E, R>) =>
  Effect.map(actual, (value) => expect(value));
