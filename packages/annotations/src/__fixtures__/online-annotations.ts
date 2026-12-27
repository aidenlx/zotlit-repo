import { Clock, Effect, Exit, Layer, PubSub, Redacted, Schema, Scope, Stream, SubscriptionRef } from "effect";
import { expect } from "vitest";

import { createFixtureSchema } from "@zotlit/db-testing";
import { createClient } from "@zotlit/db/__fixtures__/client";
import type { NodeDatabaseClient } from "@zotlit/db/client/node";
import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import {
  FakeZoteroApi,
  layerWebApiFetch,
  LostAnswer,
} from "@zotlit/web-library/fake-zotero-api";
import {
  inProcessReadsService,
  sharedClientOpener,
} from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type { ZoteroReadsEvent } from "@zotlit/zotero-reads/client/service.ts";
import { DbUnavailable } from "@zotlit/zotero-reads/contract/rpc.ts";
import type { AccessAnswer, OnlineAccess } from "@zotlit/plugin-services/core/library-source/access.ts";
import { onlineAccessOf } from "@zotlit/plugin-services/obsidian/library-source/online-access.ts";
import type { KeyDescription } from "@zotlit/zotero-api";
import { GroupRoles } from "@zotlit/zotero-api/object";

import {
  FIXTURE_ROWS,
  GROUP_ID,
  moveToGroup,
  nextChangeOf,
} from "./annotation-repository.ts";
import type { GroupLibrary } from "./annotation-repository.ts";

import type { UnsentAnnotation } from "#core/unsent-annotation/model.ts";
import type { UnsentStore } from "#core/unsent-annotation/store.ts";
import { statusOf, wordOf } from "#core/unsent-annotation/delivery.ts";
import type { EditingCapability } from "#obsidian/annotation-repository/capability.ts";
import type { OnlineLibrary } from "#obsidian/annotation-repository/online/edit-access.ts";
import { onlineEditAccess, zoteroAccount } from "#obsidian/annotation-repository/online/edit-access.ts";
import { layerUnsentSender, UnsentSender } from "#obsidian/annotation-repository/online/sender.ts";
import { layerOnlineAnnotationRepository } from "#obsidian/annotation-repository/online/service.ts";
import {
  layerUnsentAnnotations,
  UnsentAnnotations,
} from "#obsidian/annotation-repository/online/unsent-annotations.ts";
import { AnnotationRepository } from "#obsidian/annotation-repository/service.ts";

export const USER_ID = 42;
const REPLICA_VERSION = 5;

export function deviceDisk(seed: readonly UnsentAnnotation[] = []) {
  const records = new Map<string, UnsentAnnotation>();
  const idOf = (userID: number, key: string) => `${userID}/${key}`;
  for (const record of seed) records.set(idOf(record.userID, record.key), record);
  const disk = {
    full: false,
    writing: async () => {},
    records: () => [...records.values()],
    open: async (): Promise<UnsentStore> => {
      const write = async (change: () => void) => {
        if (disk.full) throw new Error("The disk is full");
        await disk.writing();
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
     insert into libraries (libraryID, type, version, clientVersion)
       values (1, 'user', ${REPLICA_VERSION}, ${REPLICA_VERSION});
     update items set version = ${REPLICA_VERSION}, clientVersion = ${REPLICA_VERSION};`,
  );
  if (group) moveToGroup(client, group);
  if (group?.userID === undefined)
    client.sqlite
      .prepare("insert into settings (setting, key, value) values ('account', 'userID', ?)")
      .run(USER_ID);
  return client;
}

const TYPES = ["", "highlight", "note", "image", "ink", "underline", "text"];
export const API_KEY = "OnlineAnnotationsTestKey";
export const WRITE_ALL: KeyDescription["access"] = {
  user: { library: true, write: true },
  groups: { all: { library: true, write: true } },
};

function zoteroServer(
  client: NodeDatabaseClient,
  {
    clock,
    group,
    key = WRITE_ALL,
  }: {
    readonly clock: Clock.Clock;
    readonly group?: GroupLibrary;
    readonly key?: KeyDescription["access"];
  },
) {
  const api = new FakeZoteroApi({ userID: USER_ID, username: "researcher" });
  const library = group
    ? api.addGroup({
        id: GROUP_ID,
        version: 1,
        data: { name: "Group", owner: 7, libraryEditing: "admins" },
      })
    : api.user;
  const rows = client.sqlite
    .prepare(
      `select items.key, type, text, comment, color, pageLabel, sortIndex, position
       from itemAnnotations join items using (itemID)
       where parentItemID = 47`,
    )
    .all() as Record<string, string | null>[];
  library.putItem({
    key: "RGRPDF24",
    itemType: "attachment",
    linkMode: "imported_file",
    contentType: "application/pdf",
  });
  for (const row of rows)
    library.putItem({
      key: row["key"]!,
      itemType: "annotation",
      parentItem: "RGRPDF24",
      annotationType: TYPES[Number(row["type"])],
      ...(row["text"] && { annotationText: row["text"] }),
      annotationComment: row["comment"] ?? "",
      annotationColor: row["color"],
      annotationPageLabel: row["pageLabel"],
      annotationSortIndex: row["sortIndex"],
      annotationPosition: row["position"],
      tags: [],
    });
  library.version = REPLICA_VERSION;
  for (const item of library.items.values()) {
    item.version = REPLICA_VERSION;
    item.data = { ...item.data, version: REPLICA_VERSION };
  }
  api.addKey(API_KEY, key);
  const network = { connected: true };
  const times: number[] = [];
  const current: {
    apiKey: Redacted.Redacted<string> | null;
    access: KeyDescription["access"];
  } = { apiKey: Redacted.make(API_KEY), access: key };
  return {
    api,
    library,
    network,
    current,
    renewKey: () => {
      const renewed = "OnlineAnnotationsRenewedKey";
      api.addKey(renewed, key);
      current.apiKey = Redacted.make(renewed);
    },
    give: (next: KeyDescription["access"]) => {
      api.addKey(API_KEY, next);
      current.access = next;
    },
    times,
    layer: layerWebApiFetch(async (url, init) => {
      times.push(clock.currentTimeMillisUnsafe());
      if (!network.connected) throw new LostAnswer();
      return api.handle(new Request(url, init));
    }),
    writes: () =>
      api.requests.flatMap(({ method }) => (method === "GET" ? [] : [method])),
  };
}

export const onlineRepository = Effect.fnUntraced(function* (
  options: {
    readonly disk?: ReturnType<typeof deviceDisk>;
    readonly group?: GroupLibrary;
    readonly capability?: EditingCapability;
    readonly sends?: boolean;
    readonly knownAccess?: OnlineAccess;
    readonly key?: KeyDescription["access"];
    readonly zotero?: ReturnType<typeof zoteroServer>;
  } = {},
) {
  const { disk = deviceDisk(), group } = options;
  const stack = yield* Effect.acquireRelease(
    Effect.sync(() => new AsyncDisposableStack()),
    (held) => Effect.promise(() => held.disposeAsync()),
  );
  const client = replicaRows(stack, group);
  const zotero =
    options.zotero ?? zoteroServer(client, {
      clock: yield* Clock.Clock,
      group,
      key: options.key,
    });
  const source = stack.use(inProcessReadsService(sharedClientOpener(client)));
  const events = yield* PubSub.unbounded<ZoteroReadsEvent>();
  const access: {
    /** In place of what the answer gives to the tools. */
    capability: EditingCapability | null;
    asked: number;
    onCheck: () => void;
  } = {
    capability: options.capability ?? null,
    asked: 0,
    onCheck: () => {},
  };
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
      reads: source.reads,
    }),
  );
  const known = (
    access: OnlineAccess,
  ): Extract<AccessAnswer["access"], { kind: "known" }> => ({ kind: "known", access });
  const told = yield* SubscriptionRef.make<AccessAnswer>({
    access: known(
      options.knownAccess ?? {
        userID: USER_ID,
        library: { access: "edit", notes: true },
        groups: { [GROUP_ID]: "edit" },
      },
    ),
    serial: 0,
    era: 0,
  });
  let checkedKey = zotero.current.apiKey;
  const answers = SubscriptionRef.changes(told);
  const onlineLibrary: OnlineLibrary = {
    access: Effect.map(SubscriptionRef.get(told), ({ access: now }) => now),
    accessChanges: Stream.map(answers, ({ access: now }) => now),
    accessAnswers: answers,
    checkAccess: Effect.suspend(() => {
      access.asked += 1;
      access.onCheck();
      const { apiKey } = zotero.current;
      const isNewKey = apiKey !== checkedKey;
      checkedKey = apiKey;
      return SubscriptionRef.updateAndGet(told, ({ serial, era }) => ({
        access: known(
          onlineAccessOf(
            {
              userID: USER_ID,
              username: "researcher",
              access: zotero.current.access,
            },
            [...zotero.api.groups.values()].map(({ group: held }) =>
              Schema.decodeUnknownSync(GroupRoles)(held),
            ),
          ),
        ),
        serial: serial + 1,
        era: isNewKey ? era + 1 : era,
      }));
    }),
    webApi: Effect.sync(() => {
      const { apiKey } = zotero.current;
      return apiKey && { apiKey, baseUrl: zotero.api.baseUrl };
    }),
  };
  const editAccess = onlineEditAccess(onlineLibrary);
  const wakes = yield* PubSub.unbounded<void>();
  const scope = yield* Scope.make();
  yield* Effect.addFinalizer(() => Scope.close(scope, Exit.void));
  const services = yield* Layer.buildWithScope(
      layerOnlineAnnotationRepository({
        access: {
          ...editAccess,
          capabilityOf: (groupID) =>
            access.capability
              ? Effect.succeed(access.capability)
              : editAccess.capabilityOf(groupID),
        },
      }).pipe(
      Layer.provideMerge(
        layerUnsentSender({
          answers,
          check: onlineLibrary.checkAccess,
          account:
            options.knownAccess || options.sends
              ? zoteroAccount(onlineLibrary)
              : Effect.succeed(null),
          wakes: Stream.fromPubSub(wakes),
        }),
      ),
      Layer.provideMerge(layerUnsentAnnotations(disk.open)),
      Layer.provide([reads, notices.layer, zotero.layer]),
    ),
    scope,
  );
  const service = yield* AnnotationRepository.pipe(
    Effect.provideContext(services),
  );
  const unsent = yield* UnsentAnnotations.pipe(Effect.provideContext(services));
  const sender = yield* UnsentSender.pipe(Effect.provideContext(services));

  const sync = Effect.fnUntraced(function* (version: number, sql?: string) {
    if (sql) client.sqlite.exec(sql);
    client.sqlite.exec(`update libraries set version = ${version}`);
    const announced = yield* nextChangeOf(service);
    yield* PubSub.publish(events, { _tag: "changed" });
    yield* announced;
  });
  const waiting = Effect.gen(function* () {
    const state = yield* sender.state;
    return (yield* unsent.records).filter(
      (record) => statusOf(record, wordOf(state, record))?.kind === "waiting",
    );
  });
  return {
    service,
    unsent,
    waiting,
    disk,
    access,
    notices,
    reading,
    reads,
    sync,
    sender,
    zotero,
    onlineLibrary,
    wake: PubSub.publish(wakes, undefined),
    /** Until the next `checkAccess`. */
    loseConnection: SubscriptionRef.update(told, (answer) => ({
      ...answer,
      access: { kind: "blocked" as const, problem: "Connect Zotero again." },
    })),
    close: Scope.close(scope, Exit.void),
  };
});

export const expected = <A, E, R>(actual: Effect.Effect<A, E, R>) =>
  Effect.map(actual, (value) => expect(value));
