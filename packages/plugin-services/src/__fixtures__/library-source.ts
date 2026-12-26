import type { Settings } from "#core/settings/schema.ts";
import type { OnlineAccessPorts } from "#obsidian/library-source/online-access.ts";
import type {
  WebReadsClient,
  WebStart,
} from "#obsidian/library-source/service.ts";
import type { StoredReplicaFolder } from "#obsidian/library-source/stored-replica.ts";
import type { ReplicaFolderRefused } from "#obsidian/library-source/stored-replica.ts";
import { expect } from "@effect/vitest";
import type { Scope } from "effect";
import {
  Context,
  DateTime,
  Deferred,
  Effect,
  Exit,
  Layer,
  Option,
  PubSub,
  Redacted,
  Stream,
  SubscriptionRef,
  Ref,
} from "effect";
import type { Socket } from "effect/socket";

import { MemoryDeviceStorage } from "@zotlit/obsidian-kit/__fixtures__/obsidian-device-storage.ts";
import type { AccountZoteroState } from "@zotlit/obsidian-kit/account-zotero.ts";
import { layerDeviceStorageFrom } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import { ObsidianEnv } from "@zotlit/obsidian-kit/obsidian-env.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { toInstant } from "@zotlit/plugin-kernel/worker/effect-clock.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";
import type { MemoryWebSocket } from "@zotlit/zotero-api/memory-socket";
import { makeChangeFeed } from "@zotlit/zotero-reads/contract/change-feed.ts";
import type {
  ChangeEvent,
  WebApiReadsConfig,
  ZoteroReadsClient,
} from "@zotlit/zotero-reads/contract/rpc.ts";
import { DbUnavailable } from "@zotlit/zotero-reads/contract/rpc.ts";
import type {
  WebSyncProgress,
  WebSyncStatus,
} from "@zotlit/zotero-reads/contract/web-worker-rpc.ts";
import { plan } from "@zotlit/zotero-reads/worker/replica-plan.ts";

import { platformDefaults } from "#__fixtures__/platform-settings.ts";
import { withReplicaRoot } from "#obsidian/library-source/__fixtures__.ts";
import {
  CONSENTED_ACCOUNT_KEY,
  PENDING_REMOVAL_KEY,
} from "#obsidian/library-source/consent.ts";
import { layerLibrarySource, layerWebLibrarySource, LibrarySource, LibrarySourceActivity, ZoteroFileSource } from "#obsidian/library-source/service.ts";
import { LIBRARY_SOURCE_KEY, WEB_API_KEY_SECRET_KEY, WEB_API_URL_KEY } from "#obsidian/library-source/storage-keys.ts";
import type {
  CorePackPorts,
  ResourcePackPorts,
} from "#obsidian/managed-binary/pack-platform.ts";
import { ResourcePackPlatform } from "#obsidian/managed-binary/pack-platform.ts";
import { PluginSettings } from "#obsidian/settings/service.ts";

type WebOverrides = {
  readonly [K in keyof WebReadsClient]?: (...args: never[]) => unknown;
};

export const webClientOf = (overrides: WebOverrides): WebReadsClient =>
  overrides as WebReadsClient;

export const KEY = "invented0key0for0tests00";
export const OTHER_KEY = "another0invented0key000";
export const THIRD_KEY = "third0invented0key00000";
export const RENEWED_KEY = "renewed0invented0key000";
export const ACCOUNTS: Readonly<Record<string, number>> = {
  [KEY]: 42,
  [RENEWED_KEY]: 42,
  [OTHER_KEY]: 99,
  [THIRD_KEY]: 7,
};

export interface Replica {
  account: number | undefined;
  locale: string | null;
  committed: boolean;
}

export const replicaOf = (account = 42, locale = "en-US"): Replica => ({
  account,
  locale,
  committed: true,
});
export const SECRET_NAME = "zotero-reading-key";

export const SYNCED: WebSyncStatus = {
  state: "ready",
  syncing: false,
  syncId: null,
  waitingForReaders: false,
  problem: null,
  progress: null,
  zoteroLocale: "en-US",
  unconsentedUserID: null,
  libraries: [
    {
      library: { type: "user", id: 42 },
      committedVersion: 7,
      lastSync: toInstant(DateTime.makeUnsafe("2026-11-20T09:30:00Z")),
      retained: { deferred: 0, skipped: 0 },
    },
  ],
  groupVersions: {},
};

interface Worker {
  readonly calls: string[];
  readonly configs: WebApiReadsConfig[];
  stopped: boolean;
  readonly breakChanges: Effect.Effect<void>;
  readonly push: (progress: WebSyncProgress | null) => Effect.Effect<void>;
  readonly refreshing: Effect.Effect<void>;
}

interface Behaviour {
  refresh: Effect.Effect<void, DbUnavailable>;
  remove: Effect.Effect<void, DbUnavailable>;
  status: WebSyncStatus;
  die: boolean;
  configure: Effect.Effect<void>;
  stop: Effect.Effect<boolean>;
  readonly revoked: Set<string>;
}

const boundaries = new Set<() => void>();
const crossed = () => {
  for (const wake of Array.from(boundaries)) wake();
};

export const until = <A, E, R>(check: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    for (;;) {
      const next = Deferred.makeUnsafe<void>();
      const wake = () => {
        Deferred.doneUnsafe(next, Effect.void);
      };
      boundaries.add(wake);
      const exit = yield* Effect.exit(check);
      if (Exit.isSuccess(exit)) {
        boundaries.delete(wake);
        return exit.value;
      }
      yield* Deferred.await(next);
      boundaries.delete(wake);
    }
  });

export class FailingDeviceStorage extends MemoryDeviceStorage {
  readonly refused = new Set<string>();
  readonly unreadable = new Set<string>();
  override loadLocalStorage(key: string): unknown {
    if (this.unreadable.has(key)) throw new Error("the disk cannot be read");
    return super.loadLocalStorage(key);
  }
  readonly writes: string[] = [];
  override saveLocalStorage(key: string, data: unknown): void {
    if (this.refused.has(key)) throw new Error("disk full");
    this.writes.push(`${key}=${JSON.stringify(data)}`);
    super.saveLocalStorage(key, data);
    crossed();
  }
}

export const connectedAs = (
  key: string,
  userId = ACCOUNTS[key]!,
): AccountZoteroState => ({
  kind: "connected",
  userId,
  userName: "ada",
  access: {},
  key: Redacted.make(key),
});

export type FakeAccountZotero = ReturnType<typeof fakeAccountZotero>;

export const fakeAccountZotero = (start: AccountZoteroState) => {
  const held = {
    state: start,
    answer: undefined as Effect.Effect<AccountZoteroState> | undefined,
    refusals: [] as AccountZoteroState[],
  };
  const asked: string[] = [];
  const flips = Effect.runSync(PubSub.unbounded<void>());
  const pageCloses = Effect.runSync(PubSub.unbounded<void>());
  const ask = (name: string) =>
    Effect.suspend(() => {
      asked.push(name);
      return held.answer ?? Effect.succeed(held.state);
    });
  return {
    held,
    asked,
    change: (state: AccountZoteroState) =>
      Effect.suspend(() => {
        held.state = state;
        return Effect.asVoid(PubSub.publish(flips, undefined));
      }),
    closePage: Effect.asVoid(PubSub.publish(pageCloses, undefined)),
    service: {
      signedIn: Effect.sync(() => held.state.kind !== "signed-out"),
      changes: Stream.fromPubSub(flips),
      current: ask("current"),
      refresh: ask("refresh"),
      openAccountPage: Effect.sync(() => {
        asked.push("openAccountPage");
      }),
      openAccessPage: Effect.sync(() => {
        asked.push("openAccessPage");
      }),
      pageClosed: Stream.fromPubSub(pageCloses),
      renew: () => ask("renew"),
      reportRefused: () =>
        Effect.suspend(() => {
          asked.push("reportRefused");
          held.state = held.refusals.shift() ?? held.state;
          return Effect.succeed(held.state);
        }),
    },
  };
};

export const fileReads = stubService<ZoteroReadsClient>("FileReads", {});
export const layerFileSource = Layer.succeed(
  ZoteroFileSource,
  ZoteroFileSource.of({ reads: Effect.succeed(fileReads) }),
);

export const setup = Effect.fn("setup")(function* (
  options: {
    readonly webOnly?: boolean;
    readonly source?: "web-api";
    readonly key?: string;
    readonly consented?: number | null;
    readonly replica?: Replica;
    readonly device?: FailingDeviceStorage;
    readonly system?: string;
    readonly systemLanguage?: Effect.Effect<string | null>;
    readonly start?: WebStart["kind"];
    readonly urlOverride?: boolean;
    readonly die?: boolean;
    readonly removalPending?: boolean;
    readonly removal?: Effect.Effect<
      void,
      DbUnavailable | ReplicaFolderRefused
    >;
    readonly unconsented?: number;
    readonly schema?: Effect.Effect<number | null>;
    readonly language?: string;
    readonly lifetime?: Scope.Scope;
    readonly others?: readonly StoredReplicaFolder[];
    readonly othersUnreadable?: DbUnavailable;
    readonly searchArrived?: Ref.Ref<boolean>;
    readonly startUnawaited?: boolean;
    readonly idle?: boolean;
    readonly webSocket?: Socket.WebSocketConstructor["Service"];
    readonly account?: FakeAccountZotero;
    readonly revoked?: string;
    readonly onlineAccess?: OnlineAccessPorts;
  } = {},
) {
  const device = options.device ?? new FailingDeviceStorage();
  const replica = options.replica ?? replicaOf();
  const forget = () => {
    if (replica.account !== undefined || replica.committed)
      device.writes.push(`delete:${replica.account}`);
    replica.account = undefined;
    replica.locale = null;
    replica.committed = false;
    crossed();
  };
  if (options.source) device.saveLocalStorage(LIBRARY_SOURCE_KEY, "web-api");
  const consented = options.consented === undefined ? 42 : options.consented;
  if (consented !== null && !options.device)
    device.saveLocalStorage(CONSENTED_ACCOUNT_KEY, consented);
  if (options.removalPending)
    device.saveLocalStorage(PENDING_REMOVAL_KEY, true);
  if (!options.device)
    device.saveLocalStorage(WEB_API_URL_KEY, "http://127.0.0.1:9");
  const secrets = new Map<string, string>();
  if (options.key) {
    secrets.set(SECRET_NAME, options.key);
    if (!options.device)
      device.saveLocalStorage(WEB_API_KEY_SECRET_KEY, SECRET_NAME);
  }
  const settings = yield* SubscriptionRef.make<Readonly<Settings>>(
    options.language
      ? { ...platformDefaults, "zotero.language": options.language }
      : platformDefaults,
  );
  const packChanges = yield* PubSub.unbounded<void>();
  const focus = yield* SubscriptionRef.make(true);
  let answer: WebStart["kind"] = options.start ?? "ready";
  const behaviour: Behaviour = {
    refresh: Effect.void,
    remove: Effect.void,
    status: { ...SYNCED, unconsentedUserID: options.unconsented ?? null },
    die: options.die ?? false,
    configure: Effect.void,
    stop: Effect.succeed(false),
    revoked: new Set(options.revoked ? [options.revoked] : []),
  };
  const workers: Worker[] = [];
  const removed: string[] = [];
  const runningAtRemoval: number[] = [];
  let others = options.others ?? [];
  const otherRemovals: string[] = [];
  let starts = 0;
  let statusReads = 0;
  let openedSnapshots = 0;
  let removal: Effect.Effect<void, DbUnavailable | ReplicaFolderRefused> =
    options.removal ?? Effect.void;
  const startWeb = (config: WebApiReadsConfig) =>
    Effect.gen(function* () {
      starts++;
      device.writes.push("startWeb");
      crossed();
      if (behaviour.die)
        return yield* cannotFail(
          "The test makes the Worker module fail",
          "the Worker module failed",
        );
      if (answer === "code-unreadable") return { kind: answer } as const;
      if (answer !== "ready")
        return answer === "failed"
          ? ({ kind: answer, detail: "unreadable" } as const)
          : ({ kind: answer } as const);
      const broken = yield* Deferred.make<void, DbUnavailable>();
      const progress = yield* PubSub.unbounded<WebSyncProgress | null>();
      let listeners = 0;
      const worker: Worker = {
        push: (next) => Effect.asVoid(PubSub.publish(progress, next)),
        refreshing: Effect.andThen(
          until(Effect.sync(() => expect(listeners).toBeGreaterThanOrEqual(2))),
          Effect.suspend(() =>
            events.publish({ _tag: "refreshing", active: true }),
          ),
        ),
        calls: [],
        configs: [config],
        stopped: false,
        breakChanges: Effect.asVoid(
          Deferred.fail(
            broken,
            DbUnavailable.make({ message: "the Worker port closed" }),
          ),
        ),
      };
      workers.push(worker);
      crossed();
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          worker.stopped = true;
          crossed();
        }),
      );
      const events = yield* makeChangeFeed((): [ChangeEvent] => {
        listeners++;
        crossed();
        return [{ _tag: "state", state: "ready", error: null }];
      });
      let snapshots = 0;
      let released = yield* Deferred.make<void>();
      yield* Deferred.succeed(released, undefined);
      const call = (name: string) =>
        Effect.sync(() => {
          worker.calls.push(name);
          crossed();
        });
      let problem: WebSyncStatus["problem"] = null;
      let unconsented: number | null = null;
      const syncModel = Effect.sync(() => {
        const current = worker.configs.at(-1)!;
        const zoteroLocale = current.zoteroLocale ?? "en-US";
        const key = current.apiKey ? Redacted.value(current.apiKey) : "";
        const keyUserID = behaviour.revoked.has(key)
          ? undefined
          : ACCOUNTS[key];
        if (keyUserID === undefined) {
          unconsented = null;
          problem = { _tag: "key-invalid", message: "an unknown key" };
          return;
        }
        const decision = plan({
          keyUserID,
          readsLibraries: true,
          consentedUserID: current.consentedUserID,
          storedUserID: replica.account,
          replicaLocale: replica.locale,
          committed: replica.committed,
          zoteroLocale,
        });
        unconsented =
          decision.kind === "await-consent" ? decision.keyUserID : null;
        problem =
          decision.kind === "refuse"
            ? {
                _tag: "account-changed",
                message: "another account",
                consentedUserID: decision.consentedUserID,
                storedUserID: decision.storedUserID,
                keyUserID: decision.keyUserID,
              }
            : null;
        if (decision.kind === "rebuild" && decision.reason === "account")
          forget();
        if (decision.kind === "rebuild" && decision.reason === "language")
          replica.locale = zoteroLocale;
        if (
          decision.kind === "rebuild" ||
          decision.kind === "first-build" ||
          decision.kind === "incremental"
        ) {
          replica.account = keyUserID;
          replica.locale ??= zoteroLocale;
          replica.committed = true;
          device.writes.push(`download:${keyUserID}:${replica.locale}`);
        }
      });
      const client = webClientOf({
        Changes: () =>
          Stream.merge(
            events.changes,
            Stream.fromEffect(Deferred.await(broken)).pipe(Stream.drain),
          ),
        Refresh: () =>
          Effect.andThen(
            Effect.andThen(call("Refresh"), behaviour.refresh),
            Effect.andThen(
              syncModel,
              Effect.suspend(() => {
                const refused = problem ?? behaviour.status.problem;
                return refused
                  ? Effect.fail(
                      DbUnavailable.make({ message: refused.message }),
                    )
                  : Effect.void;
              }),
            ),
          ).pipe(
            Effect.ensuring(
              events.publish({ _tag: "refreshing", active: false }),
            ),
          ),
        Configure: (next: WebApiReadsConfig) =>
          Effect.andThen(
            behaviour.configure,
            Effect.sync(() => {
              worker.configs.push(next);
              worker.calls.push(
                `Configure:${[next.zoteroLocale, next.consentedUserID]
                  .filter((part) => part !== undefined)
                  .join(":")}`,
              );
              crossed();
            }),
          ),
        RemoveReplica: () =>
          Effect.andThen(
            Effect.suspend(() => Deferred.await(released)),
            Effect.andThen(
              Effect.sync(() => {
                worker.calls.push("RemoveReplica");
                device.writes.push("RemoveReplica");
                crossed();
              }),
              Effect.andThen(behaviour.remove, Effect.sync(forget)),
            ),
          ),
        SyncProgress: () => Stream.fromPubSub(progress),
        StopSync: ({ syncId }: { readonly syncId: number }) =>
          Effect.andThen(
            call(`StopSync:${syncId}`),
            Effect.suspend(() => behaviour.stop),
          ),
        SyncStatus: () =>
          Effect.sync((): WebSyncStatus => {
            statusReads++;
            crossed();
            return {
              ...behaviour.status,
              problem: problem ?? behaviour.status.problem,
              unconsentedUserID: unconsented,
              zoteroLocale: replica.locale,
            };
          }),
        SourceIdentity: () =>
          Effect.succeed({
            kind: "web-api",
            id: "web-api:42",
            userID: 42,
            username: "ada",
          }),
        Snapshot: () =>
          Stream.unwrap(
            Effect.gen(function* () {
              if (snapshots++ === 0) released = yield* Deferred.make<void>();
              openedSnapshots++;
              crossed();
              return Stream.never.pipe(
                Stream.ensuring(
                  Effect.suspend(() =>
                    --snapshots === 0
                      ? Deferred.succeed(released, undefined)
                      : Effect.void,
                  ),
                ),
              );
            }),
          ),
      });
      return { kind: "ready", client } as const;
    });
  const build = <A, E, R>(layer: Layer.Layer<A, E, R>) =>
    options.lifetime
      ? Layer.buildWithScope(layer, options.lifetime)
      : Layer.build(layer);
  let busy = 0;
  let began = 0;
  let watching = 0;
  const watched = <A>(changes: Stream.Stream<A>) =>
    Stream.unwrap(
      Effect.sync(() => {
        watching++;
        crossed();
        return changes;
      }),
    );
  const context = yield* build(
    withReplicaRoot(
      options.webOnly ? layerWebLibrarySource : layerLibrarySource,
      Option.fromUndefinedOr(options.account?.service),
    )({
      startWeb,
      poolDirectory: Effect.succeed("/zotlit/test-vault"),
      systemLanguage:
        options.systemLanguage ?? Effect.succeed(options.system ?? "en-US"),
      focused: SubscriptionRef.changes(focus),
      input: options.idle ? Stream.never : Stream.tick("1 minute"),
      ...(options.webSocket && { webSocket: options.webSocket }),
      secrets: { getSecret: (id) => secrets.get(id) ?? null },
      ...(options.onlineAccess && { onlineAccess: options.onlineAccess }),
      reload: Effect.void,
      otherStoredReplicas: Effect.suspend(() =>
        options.othersUnreadable
          ? Effect.fail(options.othersUnreadable)
          : Effect.succeed({ scope: "gone-vaults" as const, folders: others }),
      ),
      removeOtherStoredReplica: (id) =>
        Effect.sync(() => {
          otherRemovals.push(id);
          others = others.filter((folder) => folder.id !== id);
          crossed();
        }),
      ...(options.searchArrived && {
        searchArrived: Ref.get(options.searchArrived),
      }),
      removeStoredReplica: (directory) =>
        Effect.andThen(
          Effect.sync(() => {
            removed.push(directory);
            runningAtRemoval.push(
              workers.filter((worker) => !worker.stopped).length,
            );
            device.writes.push("removeStoredReplica");
            crossed();
          }),
          Effect.andThen(
            Effect.suspend(() => removal),
            Effect.sync(forget),
          ),
        ),
      ...(options.schema ? { serverSchemaVersion: () => options.schema! } : {}),
      ...(options.urlOverride === false
        ? {}
        : {
            webApiUrlOverride: Effect.sync(() =>
              device.loadLocalStorage(WEB_API_URL_KEY),
            ),
          }),
    }).pipe(
      Layer.provide([
        layerFileSource,
        layerDeviceStorageFrom(device),
        Layer.mock(PluginSettings)({
          current: SubscriptionRef.get(settings),
          changes: watched(SubscriptionRef.changes(settings)),
        }),
        Layer.succeed(ResourcePackPlatform, {
          pandoc: stubService<ResourcePackPorts>("ResourcePackPorts", {}),
          core: stubService<CorePackPorts>("CorePackPorts", {
            locate: Effect.succeed(null),
            changes: Stream.unwrap(
              Effect.map(PubSub.subscribe(packChanges), (subscription) => {
                watching++;
                crossed();
                return Stream.fromSubscription(subscription);
              }),
            ),
          }),
        }),
        Layer.succeed(
          ObsidianEnv,
          stubService<ObsidianEnv["Service"]>("ObsidianEnv", {
            language: "en",
          }),
        ),
      ]),
    ),
  ).pipe(
    Effect.provideService(LibrarySourceActivity, {
      began: () => {
        busy++;
        began++;
      },
      ended: () => {
        busy--;
        crossed();
      },
    }),
  );
  const source = Context.get(context, LibrarySource);
  yield* Stream.runForEach(source.viewChanges, () => Effect.sync(crossed)).pipe(
    Effect.forkScoped({ startImmediately: true }),
  );
  const idle = until(Effect.sync(() => expect(busy).toBe(0)));
  if (options.webOnly || source.active !== "file") {
    yield* until(Effect.sync(() => expect(watching).toBeGreaterThanOrEqual(2)));
    if (!options.startUnawaited) yield* idle;
  }
  return {
    context,
    idle,
    began: () => began,
    device,
    secrets,
    settings,
    workers,
    removed,
    runningAtRemoval,
    otherRemovals,
    behaviour,
    replica,
    starts: () => starts,
    statusReads: () => statusReads,
    snapshots: () => openedSnapshots,
    failRemoval: (error: DbUnavailable | ReplicaFolderRefused) => {
      removal = Effect.fail(error);
    },
    setAnswer: (next: WebStart["kind"]) => {
      answer = next;
    },
    packChanged: PubSub.publish(packChanges, undefined),
    setFocus: (on: boolean) => SubscriptionRef.set(focus, on),
  };
});

export const serviceOf = (built: Effect.Success<ReturnType<typeof setup>>) =>
  Effect.succeed(Context.get(built.context, LibrarySource));

export const streamFrame = (
  event: string,
  data: Record<string, unknown> = {},
) => JSON.stringify({ event, ...data });

export const subscribeStream = (socket: MemoryWebSocket, apiKey: string) =>
  Effect.gen(function* () {
    socket.receive(streamFrame("connected", { retry: 10_000 }));
    const command = yield* socket.nextSent;
    const sent: unknown = JSON.parse(command);
    socket.receive(
      streamFrame("subscriptionsCreated", {
        subscriptions: [{ apiKey, topics: ["/users/42"] }],
        errors: [],
      }),
    );
    for (let turn = 0; turn < 20; turn++) yield* Effect.yieldNow;
    return sent;
  });

export const refreshesOf = (worker: Worker) =>
  worker.calls.filter((call) => call === "Refresh").length;

export const settle = Effect.gen(function* () {
  for (let turn = 0; turn < 20; turn++) yield* Effect.yieldNow;
});

export const offline = Effect.fail(DbUnavailable.make({ message: "offline" }));
