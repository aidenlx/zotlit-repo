import type { WebApiAccess } from "#core/attachment-file/zotero-storage.ts";
import type {} from "#core/database/settings.ts";
import type { EditAccess } from "#core/library-source/access.ts";
import type { Redacted } from "effect";
import {
  Cause,
  Context,
  Deferred,
  Effect,
  Equal,
  Exit,
  FiberHandle,
  Layer,
  Option,
  PubSub,
  Queue,
  Ref,
  Schema,
  Scope,
  Stream,
  SubscriptionRef,
} from "effect";
import type { RpcClient, RpcClientError } from "effect/rpc";
import { Socket } from "effect/socket";
import type { SecretStorage } from "obsidian";

import type {
  AccountWithoutKey,
  AccountZoteroState,
} from "@zotlit/obsidian-kit/account-zotero.ts";
import {
  AccountZotero,
  accountZoteroText,
} from "@zotlit/obsidian-kit/account-zotero.ts";
import { DeviceStorage } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import {
  holdsSecret,
  readSecret,
} from "@zotlit/obsidian-kit/obsidian-secret-storage.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { PackBinaryRefusal } from "@zotlit/resource-pack/status.ts";
import { WEB_API_ORIGIN } from "@zotlit/zotero-api";
import {
  settledOnStop,
  stoppedErrors,
} from "@zotlit/zotero-reads/client/settle-on-stop.ts";
import type { ReadTooLarge } from "@zotlit/zotero-reads/contract/rpc.ts";
import type { WebApiReadsConfig } from "@zotlit/zotero-reads/contract/rpc.ts";
import { DbUnavailable } from "@zotlit/zotero-reads/contract/rpc.ts";
import type {
  WebSyncProgress,
  WebSyncStatus,
} from "@zotlit/zotero-reads/contract/web-worker-rpc.ts";
import { ZoteroReadsWeb } from "@zotlit/zotero-reads/contract/web-worker-rpc.ts";
import { ZOTERO_SCHEMA_VERSION } from "@zotlit/zotero-types/vocabulary";

import { userActivity } from "./activity.ts";
import { makeConsent } from "./consent.ts";
import { effectiveZoteroLanguage } from "./language.ts";
import { libraryStream } from "./library-stream.ts";
import type {
  OnlineAccessPorts,
  OpenLibrary,
  SettledAccess,
} from "./online-access.ts";
import {
  editingGiven,
  makeOnlineAccess,
  ONLINE_ACCESS_KEY,
} from "./online-access.ts";
import { makeReadsFacade, unavailable } from "./reads-facade.ts";
import { runSyncSchedule } from "./schedule.ts";
import type { LibrarySourceView, OnlineLibraryStatus } from "./status.ts";
import {
  awaitsConnection,
  formatSyncTime,
  runningSyncOf,
  statusText,
  viewOf,
} from "./status.ts";
import { LIBRARY_SOURCE_KEY, WEB_API_KEY_SECRET_KEY } from "./storage-keys.ts";
import type {
  OtherDataRefused,
  ReplicaFolderRefused,
} from "./stored-replica.ts";
import { makeSyncRuns, refreshOutcome } from "./sync-run.ts";
import type {
  LibrarySourceKind,
  OtherDataView,
  OtherStoredReplicas,
  ZoteroLanguage,
} from "./tag.ts";
import { LibrarySource, ZoteroFileSource } from "./tag.ts";

import { ResourcePackPlatform } from "#obsidian/managed-binary/pack-platform.ts";
import { PluginSettings } from "#obsidian/settings/service.ts";

export { LibrarySource, ZoteroFileSource } from "./tag.ts";
export type {
  LibrarySourceKind,
  OtherDataScope,
  OtherDataView,
  OtherStoredReplicas,
} from "./tag.ts";
export type { LibrarySourceView } from "./status.ts";

export const PROGRESS_INTERVAL = "250 millis";

export type WebReadsClient = RpcClient.FromGroup<
  typeof ZoteroReadsWeb,
  RpcClientError.RpcClientError
>;

class KeychainUnreadable extends Schema.TaggedError<
  KeychainUnreadable,
  { readonly brand: unique symbol }
>()("KeychainUnreadable", {
  cause: Schema.Defect(),
}) {}

export class SchemaVersionUnread extends Schema.TaggedError<
  SchemaVersionUnread,
  { readonly brand: unique symbol }
>()("SchemaVersionUnread", {
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

export type WebStart =
  | { readonly kind: "ready"; readonly client: WebReadsClient }
  | PackBinaryRefusal
  | { readonly kind: "code-unreadable" };

export interface LibrarySourcePorts {
  readonly onReadRefused?: (error: ReadTooLarge) => Effect.Effect<void>;
  readonly systemLanguage: Effect.Effect<string | null>;
  readonly focused: Stream.Stream<boolean>;
  readonly input: Stream.Stream<void>;
  readonly webSocket?: Socket.WebSocketConstructor["Service"];
  readonly secrets: Pick<SecretStorage, "getSecret">;
  readonly webApiUrlOverride?: Effect.Effect<unknown>;
  readonly serverSchemaVersion?: (
    baseUrl: string,
  ) => Effect.Effect<number | null, SchemaVersionUnread>;
  readonly onlineAccess: OnlineAccessPorts;
  readonly reload: Effect.Effect<void>;
}

export class ReplicaRoot extends Context.Service<
  ReplicaRoot,
  {
    startWeb(
      config: WebApiReadsConfig,
    ): Effect.Effect<WebStart, never, Scope.Scope>;
    readonly poolDirectory: Effect.Effect<string>;
    removeStoredReplica(
      poolDirectory: string,
    ): Effect.Effect<void, DbUnavailable | ReplicaFolderRefused>;
    readonly otherStoredReplicas: Effect.Effect<
      OtherStoredReplicas,
      DbUnavailable
    >;
    removeOtherStoredReplica(
      id: string,
    ): Effect.Effect<void, DbUnavailable | OtherDataRefused>;
    readonly searchArrived?: Effect.Effect<boolean>;
  }
>()("zotlit/library-source/ReplicaRoot") {}

type WebConfig = WebApiReadsConfig & {
  readonly zoteroLocale: string;
  readonly baseUrl: string;
};

type AccountConnection = Option.Option.Value<AccountZotero["Service"]>;

/** A key that the researcher chose on this device wins over the key of the account. */
type KeySource =
  | { readonly kind: "device"; readonly key: Redacted.Redacted<string> }
  | { readonly kind: "account"; readonly zotero: AccountConnection }
  | {
      readonly kind: "none";
      readonly status: Extract<
        OnlineLibraryStatus,
        { readonly kind: "no-key" | "off" }
      >;
    };

interface KeyUse {
  readonly zotero: AccountConnection | null;
  /** `false` when the running sync itself takes the key and continues with it. */
  readonly supersede: boolean;
}

interface Running {
  readonly scope: Scope.Closeable;
  readonly client: WebReadsClient;
  readonly worker: WebReadsClient;
  readonly stopReads: Effect.Effect<void>;
  config: WebConfig;
  /** `null` when the key comes from this device. */
  zotero: AccountConnection | null;
  withoutKey: AccountWithoutKey | null;
  account: string | null;
  checked: {
    readonly key: Redacted.Redacted<string>;
    readonly sync: WebSyncStatus;
  } | null;
}

const keyOf = (now: Running) => now.config.apiKey ?? null;

const replaceTargetOf = (now: Running | null): number | null => {
  const problem = now?.checked?.sync.problem;
  return now?.checked &&
    Equal.equals(now.checked.key, keyOf(now)) &&
    problem?._tag === "account-changed"
    ? problem.keyUserID
    : null;
};

const keyRefused = (now: Running, key: Redacted.Redacted<string>): boolean =>
  now.checked !== null &&
  Equal.equals(now.checked.key, key) &&
  now.checked.sync.problem?._tag === "key-invalid";

const KEY_PROBLEMS = new Set(["key-invalid", "no-access", "account-changed"]);

const textOf = (status: OnlineLibraryStatus) =>
  statusText(status, formatSyncTime);

const typedExit = <A, E>(
  exit: Exit.Exit<A, E>,
  stopped: () => DbUnavailable,
): Exit.Exit<A, E | DbUnavailable> => {
  if (Exit.isSuccess(exit)) return exit;
  const failure = Cause.findErrorOption(exit.cause);
  return failure._tag === "Some"
    ? Exit.fail(failure.value)
    : Exit.fail(stopped());
};

const asUnavailable = <A, R>(
  effect: Effect.Effect<A, DbUnavailable | RpcClientError.RpcClientError, R>,
): Effect.Effect<A, DbUnavailable, R> =>
  Effect.mapError(effect, (error) =>
    Schema.is(DbUnavailable)(error)
      ? error
      : DbUnavailable.make({ message: error.message }),
  );

function sameConfig(a: WebApiReadsConfig, b: WebApiReadsConfig): boolean {
  return (
    Equal.equals(a.apiKey, b.apiKey) &&
    a.baseUrl === b.baseUrl &&
    a.poolDirectory === b.poolDirectory &&
    a.zoteroLocale === b.zoteroLocale &&
    a.logLevel === b.logLevel &&
    a.consentedUserID === b.consentedUserID
  );
}

const makeLibrarySource = (
  shared: LibrarySourcePorts,
  fileSource: ZoteroFileSource["Service"] | null,
) =>
  Effect.gen(function* () {
    const ports = { ...shared, ...(yield* ReplicaRoot) };
    const storage = yield* DeviceStorage;
    const settings = yield* PluginSettings;
    const pack = (yield* ResourcePackPlatform).core;
    const account = yield* AccountZotero;
    const lifetime = yield* Scope.Scope;

    const load = (key: string) =>
      storage
        .load(key)
        .pipe(
          Effect.catch((error) =>
            Effect.as(
              Effect.logWarning(
                "A device record of the library source is unreadable",
              ).pipe(Effect.annotateLogs({ key, error: error.message })),
              null,
            ),
          ),
        );
    const strictSave = (key: string, value: unknown) =>
      storage
        .save(key, value)
        .pipe(
          Effect.mapError(() =>
            unavailable(m.settings_online_record_unsaved()),
          ),
        );
    const consent = makeConsent(storage);
    const kindOf = (raw: unknown): LibrarySourceKind =>
      fileSource && raw !== "web-api" ? "file" : "web-api";

    const loadResult = yield* load(LIBRARY_SOURCE_KEY);
    const active = kindOf(loadResult);
    let selected = active;
    let running: Running | null = null;
    let shown: OnlineLibraryStatus =
      active === "file" ? { kind: "file-source" } : { kind: "starting" };
    let removalsRequested = 0;
    let removalActive = yield* Effect.orElseSucceed(
      consent.removalPending,
      () => false,
    );
    const runs = makeSyncRuns<WebReadsClient>({
      stopped: () => stopped(),
      changed: Effect.suspend(() => showView),
    });
    const viewNow = () =>
      viewOf({
        selected,
        status: shown,
        replace: replaceTargetOf(running),
        removal: removalActive || removalsRequested > 0,
        stop: runs.view(running?.client ?? null, runningSyncOf(shown)),
      });
    const view = yield* SubscriptionRef.make<LibrarySourceView>(viewNow());
    yield* Effect.addFinalizer(() => PubSub.shutdown(view.pubsub));
    const showView: Effect.Effect<void> = Effect.suspend(() =>
      SubscriptionRef.set(view, viewNow()),
    );
    const status = {
      get: Effect.sync(() => shown),
      set: (next: OnlineLibraryStatus) =>
        Effect.suspend(() => {
          shown = next;
          return showView;
        }),
      update: (change: (before: OnlineLibraryStatus) => OnlineLibraryStatus) =>
        Effect.suspend(() => {
          shown = change(shown);
          return showView;
        }),
    };
    const { facade, reads } =
      active === "file" && fileSource
        ? { facade: null, reads: yield* fileSource.reads }
        : yield* Effect.map(
            makeReadsFacade(
              unavailable(textOf({ kind: "starting" })),
              shared.onReadRefused,
            ),
            (made) => ({ facade: made, reads: made.client }),
          );
    let serverSchemaVersion: number | null = null;
    const streamKey =
      yield* SubscriptionRef.make<Redacted.Redacted<string> | null>(null);
    const goodSyncs = yield* SubscriptionRef.make(0);
    const followStream = Effect.suspend(() =>
      SubscriptionRef.set(
        streamKey,
        running?.config.baseUrl === WEB_API_ORIGIN ? keyOf(running) : null,
      ),
    );

    interface Operation {
      readonly run: Effect.Effect<unknown, DbUnavailable>;
      readonly done: Deferred.Deferred<unknown, DbUnavailable>;
      readonly bound: Running | null | undefined;
    }
    const activity = yield* LibrarySourceActivity;
    const operations = yield* Queue.unbounded<Operation>();
    const queued = new Set<Operation>();
    const stopped = () => unavailable(textOf({ kind: "stopped" }));
    const unavailableBy = (status: OnlineLibraryStatus) =>
      status.kind === "pack"
        ? DbUnavailable.make({ message: textOf(status), pack: status.refusal })
        : unavailable(textOf(status));

    const isRunning = () => running !== null;
    const hasKey = () => running?.config.apiKey !== undefined;
    let closed = false;
    const enqueue = <A>(
      run: Effect.Effect<A, DbUnavailable>,
      bound?: Running | null,
    ): Effect.Effect<A, DbUnavailable> =>
      Effect.suspend(() => {
        if (closed) return Effect.fail(stopped());
        const done = Deferred.makeUnsafe<A, DbUnavailable>();
        const operation: Operation = {
          run,
          done: done as Deferred.Deferred<unknown, DbUnavailable>,
          bound,
        };
        queued.add(operation);
        activity.began();
        return Effect.andThen(
          Queue.offer(operations, operation),
          Deferred.await(done),
        );
      });

    yield* Effect.forkScoped(
      Effect.forever(
        Effect.gen(function* () {
          const operation = yield* Queue.take(operations);
          const superseded =
            operation.bound !== undefined && operation.bound !== running;
          const exit = superseded
            ? Exit.fail(stopped())
            : yield* Effect.exit(operation.run);
          queued.delete(operation);
          yield* Deferred.done(operation.done, typedExit(exit, stopped));
          activity.ended();
        }),
      ),
      { startImmediately: true },
    );
    yield* Effect.addFinalizer(() =>
      Effect.gen(function* () {
        closed = true;
        for (const operation of queued) {
          yield* Deferred.fail(operation.done, stopped());
          activity.ended();
        }
        queued.clear();
        yield* Queue.shutdown(operations);
      }),
    );

    const keySecret = Effect.map(load(WEB_API_KEY_SECRET_KEY), (name) =>
      typeof name === "string" && name ? name : null,
    );
    const readDeviceKey = (name: string) =>
      Effect.try({
        try: () =>
          holdsSecret(ports.secrets, name)
            ? Option.getOrNull(readSecret(ports.secrets, name, { trim: true }))
            : ("gone" as const),
        catch: (cause) => KeychainUnreadable.make({ cause }),
      }).pipe(
        Effect.catch((error) =>
          Effect.as(
            Effect.logWarning("Obsidian's keychain refused to answer").pipe(
              Effect.annotateLogs({ error: String(error.cause) }),
            ),
            null,
          ),
        ),
      );
    const withoutAnyKey = ({ signIn }: { readonly signIn: boolean }) =>
      Effect.map(
        Effect.all([consent.current, keySecret], { concurrency: 1 }),
        ([stored, name]): Extract<
          OnlineLibraryStatus,
          { readonly kind: "no-key" }
        > => ({
          kind: "no-key",
          ...(stored !== null && { hidden: true }),
          ...(signIn && { signIn: true }),
          ...(signIn && name !== null && { keyGone: true }),
        }),
      );
    const keySource = Effect.gen(function* (): Effect.fn.Return<
      KeySource,
      DbUnavailable
    > {
      const name = yield* keySecret;
      // Obsidian's key row cannot clear a choice whose secret is gone, so the account takes its place.
      const key = name ? yield* readDeviceKey(name) : "gone";
      if (key !== "gone")
        return key
          ? { kind: "device", key }
          : { kind: "none", status: yield* withoutAnyKey({ signIn: false }) };
      if (Option.isNone(account) || !(yield* account.value.signedIn))
        return {
          kind: "none",
          status: yield* withoutAnyKey({ signIn: Option.isSome(account) }),
        };
      return (yield* consent.turnedOff)
        ? { kind: "none", status: { kind: "off" } }
        : { kind: "account", zotero: account.value };
    });

    const language = Effect.gen(function* () {
      const setting = (yield* settings.current)["zotero.language"];
      const systemLanguage = yield* ports.systemLanguage;
      const automatic = effectiveZoteroLanguage("auto", systemLanguage);
      return {
        setting,
        automatic,
        effective: setting === "auto" ? automatic : setting,
      } satisfies ZoteroLanguage;
    }).pipe(Effect.withSpan("LibrarySource.language"));

    const baseUrl =
      __WEB_API_URL_OVERRIDE__ && ports.webApiUrlOverride
        ? Effect.gen(function* () {
            const url = yield* ports.webApiUrlOverride!;
            if (typeof url !== "string" || !url) return WEB_API_ORIGIN;
            yield* Effect.logWarning(
              "A development build sends the online library requests to another address",
            ).pipe(Effect.annotateLogs({ baseUrl: url }));
            return url;
          })
        : Effect.succeed(WEB_API_ORIGIN);

    const webApi = Effect.gen(function* () {
      const source = yield* keySource;
      if (source.kind === "none") return null;
      if (source.kind === "device")
        return { apiKey: source.key, baseUrl: yield* baseUrl };
      const state = yield* source.zotero.current;
      if (state.kind !== "connected") return null;
      return { apiKey: state.key, baseUrl: yield* baseUrl };
    }).pipe(
      Effect.orElseSucceed(() => null),
      Effect.withSpan("LibrarySource.webApi"),
    );

    const renewWebApi = Effect.fn("LibrarySource.renewWebApi")(
      function* (refused: WebApiAccess) {
        const source = yield* keySource;
        if (source.kind !== "account") return null;
        const state = yield* source.zotero.renew(refused.apiKey);
        return state.kind === "connected" &&
          !Equal.equals(state.key, refused.apiKey)
          ? { ...refused, apiKey: state.key }
          : null;
      },
      Effect.orElseSucceed(() => null),
    );

    const openLibrary = ({ status }: LibrarySourceView): OpenLibrary => ({
      status,
      key: running && keyOf(running),
      consentedUserID: running?.config.consentedUserID ?? null,
    });
    const access = yield* makeOnlineAccess({
      ports: shared.onlineAccess,
      storage,
      library: Effect.map(SubscriptionRef.get(view), (now) => openLibrary(now)),
      libraryChanges: Stream.map(SubscriptionRef.changes(view), (now) =>
        openLibrary(now),
      ),
      webApi,
      renewWebApi,
      sync: Effect.suspend(() => startSyncWithPresentKey),
    });

    const configOf = Effect.fn("LibrarySource.configOf")(function* (
      apiKey: Redacted.Redacted<string> | null,
      url: string,
    ) {
      const current = yield* settings.current;
      const consented = yield* consent.current;
      return {
        ...(consented === null ? {} : { consentedUserID: consented }),
        source: "web-api",
        ...(apiKey && { apiKey }),
        baseUrl: url,
        poolDirectory: yield* ports.poolDirectory,
        zoteroLocale: (yield* language).effective,
        logLevel: current["log.level"],
      } satisfies WebConfig;
    });

    const stop = Effect.suspend(() => {
      const before = running;
      running = null;
      if (before) runs.detach(before.client);
      return before
        ? Effect.andThen(
            Scope.close(before.scope, Exit.void),
            Effect.andThen(showView, followStream),
          )
        : Effect.void;
    });

    const halt = (next: OnlineLibraryStatus) =>
      Effect.gen(function* () {
        const quiet = running === null;
        if (!facade || (quiet && textOf(shown) === textOf(next))) {
          yield* stop;
          return false;
        }
        yield* status.set(next);
        yield* facade.absent(unavailableBy(next));
        yield* stop;
        return true;
      });
    const deviceRecord = (cause: Cause.Cause<DbUnavailable>) => {
      const failure = Cause.findErrorOption(cause);
      return failure._tag === "Some"
        ? Effect.asVoid(
            halt({ kind: "device-record", message: failure.value.message }),
          )
        : Effect.void;
    };

    const showAccount = Effect.suspend(() => {
      const now = running;
      return now
        ? status.update((before) =>
            before.kind === "running"
              ? {
                  ...before,
                  account: now.account,
                  withoutKey: now.withoutKey,
                  fromAccount: now.zotero !== null,
                }
              : before,
          )
        : Effect.void;
    });

    const poll = (client: WebReadsClient) =>
      Effect.gen(function* () {
        const poke = yield* Queue.sliding<void>(1);
        yield* Stream.runForEach(client.Changes(), () =>
          Queue.offer(poke, undefined),
        ).pipe(Effect.ignore, Effect.forkScoped({ startImmediately: true }));
        const pushed = yield* Ref.make<WebSyncProgress | null | undefined>(
          undefined,
        );
        const latest = yield* Queue.sliding<WebSyncProgress | null>(1);
        yield* Stream.runForEach(client.SyncProgress(), (progress) =>
          Queue.offer(latest, progress),
        ).pipe(Effect.ignore, Effect.forkScoped({ startImmediately: true }));
        yield* Effect.forkScoped(
          Effect.forever(
            Effect.gen(function* () {
              const progress = yield* Queue.take(latest);
              yield* Ref.set(pushed, progress);
              yield* status.update((before) =>
                before.kind === "running" && running?.client === client
                  ? { ...before, sync: { ...before.sync, progress } }
                  : before,
              );
              yield* Effect.sleep(PROGRESS_INTERVAL);
            }),
          ),
          { startImmediately: true },
        );
        for (;;) {
          const exit = yield* Effect.exit(client.SyncStatus());
          const polled = Exit.getSuccess(exit);
          const progress = yield* Ref.get(pushed);
          const sync =
            polled._tag === "Some" &&
            polled.value.syncing &&
            progress !== undefined
              ? Option.some({ ...polled.value, progress })
              : polled;
          const now = running;
          if (sync._tag === "Some" && now?.client === client) {
            const { problem } = sync.value;
            if (problem && KEY_PROBLEMS.has(problem._tag)) now.account = null;
            const target = replaceTargetOf(now);
            if (
              target !== null &&
              !sync.value.syncing &&
              !(
                problem?._tag === "account-changed" &&
                problem.keyUserID === target
              )
            )
              now.checked = null;
            yield* status.set({
              kind: "running",
              sync: sync.value,
              account: now.account,
              serverSchemaVersion,
              withoutKey: now.withoutKey,
              fromAccount: now.zotero !== null,
            });
          }
          if (sync._tag === "Some" && sync.value.syncing)
            yield* Effect.timeoutOption(Queue.take(poke), "1 second");
          else yield* Queue.take(poke);
        }
      });

    const verified = (now: Running) =>
      Effect.gen(function* () {
        const identity = yield* Effect.option(now.client.SourceIdentity({}));
        if (identity._tag === "Some" && running === now) {
          now.account =
            identity.value.kind === "web-api" ? identity.value.username : null;
          yield* showAccount;
        }
      });

    const configureNow = (now: Running) =>
      Effect.gen(function* () {
        const next = yield* configOf(keyOf(now), now.config.baseUrl);
        if (sameConfig(next, now.config)) return;
        now.config = next;
        yield* now.client.Configure(next).pipe(Effect.ignore);
      });

    const checkSchema = (now: Running) =>
      ports.serverSchemaVersion
        ? Effect.gen(function* () {
            const version = yield* ports.serverSchemaVersion!(
              now.config.baseUrl,
            );
            const newer =
              version !== null && version > ZOTERO_SCHEMA_VERSION
                ? version
                : null;
            serverSchemaVersion = newer;
            yield* status.update((before) =>
              before.kind === "running"
                ? { ...before, serverSchemaVersion: newer }
                : before,
            );
            if (newer !== null)
              yield* Effect.logWarning(
                "The Zotero server uses a newer schema than this ZotLit",
              ).pipe(
                Effect.annotateLogs({
                  serverSchemaVersion: newer,
                  vendoredSchemaVersion: ZOTERO_SCHEMA_VERSION,
                }),
              );
          }).pipe(
            Effect.catchCause((cause) =>
              Effect.logDebug("The Zotero schema version is unknown", cause),
            ),
          )
        : Effect.void;

    const grantFirst = (
      now: Running,
      key: Redacted.Redacted<string>,
      keyUserID: number,
    ) =>
      Effect.suspend(() =>
        Equal.equals(keyOf(now), key)
          ? Effect.andThen(
              consent.grantFirst(keyUserID, now.zotero !== null),
              configureNow(now),
            ).pipe(Effect.tapCause((cause) => deviceRecord(cause)))
          : Effect.void,
      );

    const refreshOnce = (now: Running, key: Redacted.Redacted<string>) =>
      Effect.gen(function* () {
        const refreshed = yield* Effect.exit(
          asUnavailable(now.client.Refresh()),
        );
        const checked = yield* Effect.exit(
          asUnavailable(now.client.SyncStatus()),
        );
        if (Exit.isSuccess(checked) && Equal.equals(keyOf(now), key)) {
          now.checked = { key, sync: checked.value };
          if (keyRefused(now, key)) yield* access.markRefused(key);
          if (running === now)
            yield* status.update((before) =>
              before.kind === "running"
                ? { ...before, sync: checked.value }
                : before,
            );
          yield* showView;
        }
        return yield* refreshOutcome(refreshed, checked);
      });

    const refreshGranted = (now: Running, key: Redacted.Redacted<string>) =>
      Effect.gen(function* () {
        const first = yield* refreshOnce(now, key);
        return first.unconsentedUserID === null
          ? first
          : yield* Effect.andThen(
              enqueue(grantFirst(now, key, first.unconsentedUserID), now),
              refreshOnce(now, key),
            );
      });

    const refreshWithAccount = (
      now: Running,
      key: Redacted.Redacted<string>,
      retries: number,
    ): ReturnType<typeof refreshGranted> =>
      Effect.gen(function* () {
        const exit = yield* Effect.exit(refreshGranted(now, key));
        const { zotero } = now;
        if (zotero === null || !keyRefused(now, key)) return yield* exit;
        const state = yield* zotero.reportRefused(key);
        yield* enqueue(
          Effect.suspend(() =>
            Equal.equals(keyOf(now), key)
              ? takeAccountState(state, { zotero, supersede: false })
              : Effect.succeed(false),
          ),
          now,
        );
        const next = keyOf(now);
        return next === null || retries === 0
          ? yield* exit
          : yield* refreshWithAccount(now, next, retries - 1);
      });

    const beginSync = (now: Running, key: Redacted.Redacted<string>) =>
      runs.begin({
        worker: now.client,
        key,
        scope: now.scope,
        refresh: Effect.suspend(() => {
          activity.began();
          return Effect.gen(function* () {
            yield* Effect.forkIn(checkSchema(now), now.scope, {
              startImmediately: true,
            });
            const sync = yield* refreshWithAccount(now, key, 1);
            yield* verified(now);
            if (sync.problem === null)
              yield* SubscriptionRef.update(goodSyncs, (count) => count + 1);
          }).pipe(Effect.ensuring(Effect.sync(activity.ended)));
        }),
      });

    const removeStored = Effect.gen(function* () {
      const now = running;
      if (now) {
        yield* now.stopReads;
        yield* Effect.exit(asUnavailable(now.worker.RemoveReplica()));
      }
      yield* stop;
      const poolDirectory = yield* ports.poolDirectory;
      yield* ports.removeStoredReplica(poolDirectory);
    });

    const removalSteps = {
      forgetKey: Effect.andThen(
        strictSave(ONLINE_ACCESS_KEY, null),
        strictSave(WEB_API_KEY_SECRET_KEY, null),
      ),
      deleteReplica: Effect.andThen(
        removeStored,
        Effect.flatMap(keySource, (source) =>
          halt(source.kind === "none" ? source.status : { kind: "no-key" }),
        ),
      ),
    };
    const removal = (
      remove: Effect.Effect<void, DbUnavailable>,
    ): Effect.Effect<void, DbUnavailable> =>
      Effect.gen(function* () {
        removalActive = true;
        yield* showView;
        const exit = yield* Effect.exit(remove);
        removalActive = Exit.isFailure(exit)
          ? yield* Effect.orElseSucceed(consent.removalPending, () => true)
          : false;
        yield* showView;
        return yield* exit;
      });

    const lost = (
      client: WebReadsClient,
      gone: Deferred.Deferred<DbUnavailable>,
    ) =>
      Effect.andThen(
        Deferred.succeed(gone, stopped()),
        Effect.forkIn(
          Effect.ignore(
            enqueue(
              Effect.suspend(() =>
                running?.client === client
                  ? Effect.andThen(
                      Effect.logError(
                        "The online library Worker stopped answering",
                      ),
                      halt({ kind: "stopped" }),
                    )
                  : Effect.void,
              ),
            ),
          ),
          lifetime,
        ),
      );

    const launch = ({
      reads,
      scope,
      config,
      zotero,
    }: {
      readonly reads: NonNullable<typeof facade>;
      readonly scope: Scope.Closeable;
      readonly config: WebConfig;
      readonly zotero: AccountConnection | null;
    }) =>
      Effect.gen(function* () {
        const started = yield* ports
          .startWeb(config)
          .pipe(Scope.provide(scope));
        if (started.kind !== "ready") {
          yield* Scope.close(scope, Exit.void);
          const changed = yield* halt(
            started.kind === "code-unreadable"
              ? { kind: "code-unreadable" }
              : { kind: "pack", refusal: started },
          );
          if (changed)
            yield* Effect.logWarning("The online library did not start").pipe(
              Effect.annotateLogs({
                reason: started.kind,
                ...(started.kind === "failed" && { detail: started.detail }),
              }),
            );
          return false;
        }
        const gone = yield* Deferred.make<DbUnavailable>();
        yield* Scope.addFinalizer(scope, Deferred.succeed(gone, stopped()));
        const client = settledOnStop(ZoteroReadsWeb, started.client, {
          stopped: gone,
          onStop: stoppedErrors(ZoteroReadsWeb),
          scope,
        });
        running = {
          scope,
          client,
          worker: started.client,
          stopReads: Effect.asVoid(Deferred.succeed(gone, stopped())),
          config,
          zotero,
          withoutKey: null,
          account: null,
          checked: null,
        };
        yield* status.set({ kind: "starting" });
        yield* followStream;
        yield* reads
          .attach(
            { ...client, Changes: started.client.Changes },
            stopped(),
            Effect.asVoid(lost(client, gone)),
          )
          .pipe(Scope.provide(scope));
        yield* Effect.forkIn(poll(client).pipe(Effect.scoped), scope, {
          startImmediately: true,
        });
        yield* Effect.logInfo("The online library started");
        return true;
      });

    const open = (
      key: Redacted.Redacted<string> | null,
      zotero: AccountConnection | null,
    ) =>
      Effect.gen(function* () {
        if (!facade) return false;
        const url = yield* baseUrl;
        const config = yield* configOf(key, url);
        const scope = yield* Scope.fork(lifetime);
        return yield* launch({ reads: facade, scope, config, zotero }).pipe(
          Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause))),
        );
      });

    const configureKey = (
      now: Running,
      key: Redacted.Redacted<string> | null,
      facts: Pick<Running, "zotero" | "withoutKey">,
    ) =>
      Effect.gen(function* () {
        const next = yield* configOf(key, now.config.baseUrl);
        now.config = next;
        now.zotero = facts.zotero;
        now.withoutKey = facts.withoutKey;
        now.account = null;
        now.checked = null;
        yield* followStream;
        yield* showAccount;
        yield* now.client.Configure(next).pipe(Effect.ignore);
      });

    const useKey = (
      now: Running,
      key: Redacted.Redacted<string>,
      { zotero, supersede }: KeyUse,
    ) =>
      Effect.gen(function* () {
        if (Equal.equals(keyOf(now), key)) {
          now.zotero = zotero;
          return false;
        }
        if (supersede) runs.supersede(now.client);
        yield* configureKey(now, key, { zotero, withoutKey: null });
        yield* Effect.logInfo("The Zotero API key changed");
        return true;
      });

    const loseKey = (
      now: Running,
      zotero: AccountConnection,
      state: AccountWithoutKey,
    ) =>
      Effect.gen(function* () {
        const checked = yield* Effect.option(now.client.SyncStatus());
        const readable =
          checked._tag === "Some" &&
          (checked.value.state === "ready" ||
            checked.value.problem?._tag === "storage");
        if (!readable)
          return yield* Effect.asVoid(halt({ kind: "no-account-key", state }));
        if (state.kind !== "unavailable") yield* access.markRefused(keyOf(now));
        yield* configureKey(now, null, { zotero, withoutKey: state });
      });

    const takeAccountState = (
      state: AccountZoteroState,
      use: KeyUse & { readonly zotero: AccountConnection },
    ): Effect.Effect<boolean, DbUnavailable> =>
      Effect.gen(function* () {
        const now = running;
        if (state.kind === "signed-out")
          return yield* Effect.as(
            Effect.flatMap(withoutAnyKey({ signIn: true }), (status) =>
              halt(status),
            ),
            false,
          );
        if (state.kind !== "connected") {
          const stays = now !== null && (yield* consent.signInMatches);
          return yield* Effect.as(
            stays
              ? loseKey(now, use.zotero, state)
              : halt({ kind: "no-account-key", state }),
            false,
          );
        }
        const stored = yield* consent.current;
        if (stored !== null) {
          const matches = stored === state.userId;
          yield* consent.setSignInMatches(matches);
          if (!matches)
            return yield* Effect.as(
              halt({ kind: "other-user", accountUserID: state.userId }),
              false,
            );
        }
        return now
          ? yield* useKey(now, state.key, use)
          : yield* open(state.key, use.zotero);
      });

    /** Opens the stored library first, so that a slow or absent network does not hold it back. */
    const followAccount = (zotero: AccountConnection, manual: boolean) =>
      Effect.gen(function* () {
        if (
          running === null &&
          (yield* consent.signInMatches) &&
          (yield* consent.current) !== null
        ) {
          yield* open(null, zotero);
          if (!isRunning()) return false;
        }
        const state = yield* manual && !hasKey()
          ? zotero.refresh
          : zotero.current;
        return yield* takeAccountState(state, { zotero, supersede: true });
      });

    const start = (manual: boolean): Effect.Effect<boolean> =>
      Effect.suspend(() => {
        if (!facade || running) return Effect.succeed(false);
        return Effect.gen(function* () {
          const pending = yield* Effect.exit(consent.removalPending);
          if (Exit.isFailure(pending))
            return yield* Effect.as(deviceRecord(pending.cause), false);
          if (pending.value) {
            const removed = yield* Effect.exit(
              removal(consent.finishRemoval(removalSteps)),
            );
            if (Exit.isFailure(removed))
              return yield* Effect.as(halt({ kind: "stopped" }), false);
          }
          const recorded = yield* Effect.exit(
            Effect.andThen(consent.current, keySource),
          );
          if (Exit.isFailure(recorded))
            return yield* Effect.as(deviceRecord(recorded.cause), false);
          const source = recorded.value;
          if (source.kind === "none")
            return yield* Effect.as(halt(source.status), false);
          return source.kind === "device"
            ? yield* open(source.key, null)
            : yield* followAccount(source.zotero, manual);
        }).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.as(
                  Effect.andThen(
                    Effect.logError("The online library did not start", cause),
                    halt({ kind: "stopped" }),
                  ),
                  false,
                ),
          ),
        );
      });

    const followKey = (manual: boolean): Effect.Effect<boolean> =>
      Effect.gen(function* () {
        if (yield* consent.removalPending)
          return yield* Effect.andThen(stop, start(manual));
        const source = yield* keySource;
        if (source.kind === "none")
          return yield* Effect.as(halt(source.status), false);
        const now = running;
        if (!now) return yield* start(manual);
        return source.kind === "device"
          ? yield* useKey(now, source.key, { zotero: null, supersede: true })
          : yield* followAccount(source.zotero, manual);
      }).pipe(
        Effect.catch((error) =>
          Effect.as(
            halt({ kind: "device-record", message: error.message }),
            false,
          ),
        ),
      );

    const firstSync = (started: boolean) =>
      Effect.suspend(() => {
        const now = running;
        const key = now && keyOf(now);
        return started && now && key
          ? Effect.asVoid(beginSync(now, key))
          : Effect.void;
      });

    const syncStep = (scheduled: boolean, onJoin: Effect.Effect<void>) =>
      Effect.gen(function* () {
        if (!facade) return;
        const joined = runs.current(running?.client ?? null);
        if (joined)
          return yield* Effect.andThen(onJoin, Deferred.await(joined.done));
        const entry = yield* enqueue(
          Effect.gen(function* () {
            const refusal = (yield* status.get).kind;
            const waitsForEvent =
              running === null &&
              (refusal === "pack" || refusal === "code-unreadable");
            if (!(scheduled && waitsForEvent)) yield* followKey(!scheduled);
            const now = running;
            const key = now && keyOf(now);
            if (!now || !key)
              return yield* now?.withoutKey
                ? unavailable(accountZoteroText(now.withoutKey))
                : unavailableBy(shown);
            return yield* beginSync(now, key);
          }),
        );
        yield* Deferred.await(entry.done);
      });

    const reconfigure = Effect.gen(function* () {
      const now = running;
      if (!now) {
        const before = yield* status.get;
        if (
          before.kind === "pack" ||
          before.kind === "code-unreadable" ||
          before.kind === "stopped"
        ) {
          const startResult = yield* start(false);
          yield* firstSync(startResult);
        }
        return;
      }
      if (facade && ports.searchArrived && (yield* ports.searchArrived)) {
        yield* Effect.logInfo(
          "The online library starts again with the Search Tokenizer",
        );
        const restartResult = yield* facade.restart(
          Effect.andThen(stop, start(false)),
        );
        yield* firstSync(restartResult);
        return;
      }
      yield* configureNow(now);
    });

    if (yield* Effect.orElseSucceed(consent.removalPending, () => false))
      yield* Effect.ignore(
        removal(consent.finishRemoval(removalSteps)).pipe(
          Effect.tapError((error) =>
            Effect.logWarning(
              "The online library data could not be removed; ZotLit tries again at the next start",
            ).pipe(Effect.annotateLogs({ error: error.message })),
          ),
        ),
      );

    if (Option.isSome(account))
      yield* Stream.runForEach(account.value.changes, () =>
        enqueue(
          Effect.gen(function* () {
            yield* consent.setSignInMatches(false);
            if (facade)
              yield* Effect.flatMap(followKey(false), (started) =>
                firstSync(started),
              );
          }).pipe(Effect.tapCause((cause) => deviceRecord(cause))),
        ).pipe(Effect.ignore),
      ).pipe(Effect.forkScoped({ startImmediately: true }));

    const userActive = yield* SubscriptionRef.make(false);
    if (facade) {
      yield* Stream.runForEach(userActivity(ports.focused, ports.input), (on) =>
        SubscriptionRef.set(userActive, on),
      ).pipe(Effect.forkScoped({ startImmediately: true }));
      yield* Stream.mergeAll(
        [Stream.as(Stream.drop(settings.changes, 1), undefined), pack.changes],
        { concurrency: "unbounded" },
      ).pipe(
        Stream.runForEach(() =>
          Effect.suspend(() => {
            activity.began();
            return Effect.ignore(enqueue(reconfigure)).pipe(
              Effect.ensuring(Effect.sync(activity.ended)),
            );
          }),
        ),
        Effect.forkScoped({ startImmediately: true }),
      );
      const changes = ports.webSocket
        ? libraryStream({
            key: SubscriptionRef.changes(streamKey),
            active: SubscriptionRef.changes(userActive),
            synced: SubscriptionRef.changes(goodSyncs),
            committed: Effect.suspend(() =>
              running
                ? Effect.map(
                    running.client.SyncStatus(),
                    ({ libraries }) => libraries,
                  )
                : Effect.succeed([]),
            ).pipe(Effect.orElseSucceed(() => [])),
          }).pipe(
            Stream.provideService(Socket.WebSocketConstructor, ports.webSocket),
          )
        : Stream.empty;
      yield* Effect.forkScoped(
        runSyncSchedule((onJoin) => syncStep(true, onJoin), {
          active: SubscriptionRef.changes(userActive),
          stream: changes,
          synced: SubscriptionRef.changes(goodSyncs),
        }),
        { startImmediately: true },
      );
    }
    yield* Effect.addFinalizer(() =>
      Effect.andThen(
        facade && running === null ? facade.absent(stopped()) : Effect.void,
        stop,
      ),
    );

    const selectKeySecret = Effect.fn("LibrarySource.selectKeySecret")(
      function* (name: string | null) {
        yield* enqueue(
          Effect.gen(function* () {
            yield* strictSave(WEB_API_KEY_SECRET_KEY, name || null);
            if (name) yield* consent.turnOn;
            if (facade) {
              const followKeyResult = yield* followKey(false);
              yield* firstSync(followKeyResult);
            }
          }),
        ).pipe(
          Effect.catch((error) =>
            Effect.logWarning(
              "A device record of the library source was not saved",
            ).pipe(Effect.annotateLogs({ error: error.message })),
          ),
        );
      },
    );

    const turnOn = enqueue(
      Effect.gen(function* () {
        yield* consent.turnOn;
        if (facade)
          yield* Effect.flatMap(followKey(true), (started) =>
            firstSync(started),
          );
      }),
    ).pipe(Effect.withSpan("LibrarySource.turnOn"));

    const syncNow = syncStep(false, Effect.void).pipe(
      Effect.withSpan("LibrarySource.syncNow"),
    );

    const startSyncWithPresentKey: Effect.Effect<void> = Effect.ignore(
      enqueue(Effect.andThen(followKey(true), firstSync(true))),
    );

    const returns = SubscriptionRef.changes(userActive).pipe(
      Stream.dropWhile((on) => on),
      Stream.filter((on) => on),
    );
    const returning = yield* FiberHandle.make();
    // On Android, a page can cover Obsidian before the effect that opens it ends.
    const beforePage = (atReturn: Effect.Effect<"wait" | "done">) => {
      let looking = false;
      const look = Effect.suspend(() => {
        looking = true;
        return Effect.ensuring(
          atReturn,
          Effect.sync(() => {
            looking = false;
          }),
        );
      });
      const pageCloses = Option.match(account, {
        onNone: () => Stream.empty,
        onSome: ({ pageClosed }) => Stream.filter(pageClosed, () => !looking),
      });
      return FiberHandle.run(
        returning,
        Stream.merge(returns, pageCloses).pipe(
          Stream.mapEffect(() => look),
          Stream.takeWhile((next) => next === "wait"),
          Stream.runDrain,
        ),
        { startImmediately: true },
      );
    };
    const connectZotero = Effect.gen(function* () {
      if (Option.isNone(account)) return;
      yield* beforePage(
        Effect.andThen(
          Effect.ignore(syncNow),
          Effect.map(status.get, (after) =>
            awaitsConnection(after) ? "wait" : "done",
          ),
        ),
      );
      yield* account.value.openAccountPage;
    }).pipe(Effect.withSpan("LibrarySource.connectZotero"));

    const askAccess = Effect.fn("LibrarySource.askAccess")(function* (
      answered: (access: SettledAccess) => Effect.Effect<void>,
    ) {
      const source = yield* keySource;
      const zotero = source.kind === "account" ? source.zotero : null;
      const before = yield* access.current;
      let told: EditAccess = { kind: "unknown" };
      const tell = (now: EditAccess) =>
        Effect.suspend(() => {
          if (now.kind === "unknown" || Equal.equals(now, told))
            return Effect.void;
          told = now;
          return answered(now);
        });
      yield* beforePage(
        Effect.gen(function* () {
          if (zotero) yield* zotero.refresh;
          const answer = yield* access.read;
          yield* startSyncWithPresentKey;
          const now = yield* access.current;
          if (answer !== null || now.kind === "blocked") yield* tell(now);
          if (answer === null || now.kind !== "known") return "wait";
          const given = editingGiven(now.access);
          return given === "all" ||
            (given === "some" && !Equal.equals(now, before))
            ? "done"
            : "wait";
        }),
      );
      yield* zotero
        ? zotero.openAccessPage
        : shared.onlineAccess.openKeySettings;
    });

    const syncStatus = Effect.suspend(() => {
      const now = running;
      if (now) return asUnavailable(now.client.SyncStatus());
      return Effect.flatMap(status.get, (shown) =>
        Effect.fail(unavailableBy(shown)),
      );
    }).pipe(Effect.withSpan("LibrarySource.syncStatus"));

    const stopSync = Effect.suspend(() => {
      const now = running;
      const syncId = runningSyncOf(shown);
      if (!now || syncId === null) return Effect.void;
      return runs.stop(now.client, syncId);
    }).pipe(Effect.withSpan("LibrarySource.stopSync"));

    const removeData = Effect.suspend(() => {
      removalsRequested++;
      return Effect.andThen(
        showView,
        enqueue(
          removal(consent.remove(removalSteps)).pipe(
            Effect.tapError(() =>
              Effect.flatMap(
                Effect.orElseSucceed(consent.removalPending, () => true),
                (recorded) =>
                  recorded ? halt({ kind: "stopped" }) : Effect.succeed(false),
              ),
            ),
          ),
        ),
      ).pipe(
        Effect.ensuring(
          Effect.suspend(() => {
            removalsRequested--;
            return showView;
          }),
        ),
      );
    }).pipe(Effect.withSpan("LibrarySource.removeData"));

    const replaceData = Effect.fn("LibrarySource.replaceData")(function* (
      keyUserID: number,
    ) {
      const now = running;
      if (!now) {
        if (shown.kind !== "other-user") return yield* unavailableBy(shown);
        return yield* enqueue(
          Effect.gen(function* () {
            if (
              shown.kind !== "other-user" ||
              shown.accountUserID !== keyUserID
            )
              return yield* unavailable(m.settings_online_replace_stale());
            yield* Effect.mapError(removeStored, (error) =>
              unavailable(error.message),
            );
            yield* consent.replaceWith(keyUserID, true);
            yield* Effect.flatMap(followKey(false), (started) =>
              firstSync(started),
            );
          }),
          now,
        );
      }
      return yield* enqueue(
        Effect.gen(function* () {
          const key = keyOf(now);
          if (key === null || replaceTargetOf(now) !== keyUserID)
            return yield* unavailable(m.settings_online_replace_stale());
          yield* consent.replaceWith(keyUserID, now.zotero !== null);
          yield* configureNow(now);
          yield* beginSync(now, key);
        }),
        now,
      );
    });

    const otherData = yield* SubscriptionRef.make<OtherDataView>({
      kind: "unread",
    });
    yield* Effect.addFinalizer(() => PubSub.shutdown(otherData.pubsub));
    const readOtherData = ports.otherStoredReplicas.pipe(
      Effect.map((listed): OtherDataView => ({ kind: "listed", ...listed })),
      Effect.catch((error) =>
        Effect.succeed<OtherDataView>({
          kind: "unreadable",
          message: error.message,
        }),
      ),
      Effect.flatMap((next) => SubscriptionRef.set(otherData, next)),
      Effect.withSpan("LibrarySource.readOtherData"),
    );
    const removeOtherData = Effect.fn("LibrarySource.removeOtherData")(
      function* (id: string) {
        yield* ports
          .removeOtherStoredReplica(id)
          .pipe(Effect.ensuring(readOtherData));
      },
    );

    return LibrarySource.of({
      active,
      view: SubscriptionRef.get(view),
      viewChanges: SubscriptionRef.changes(view),
      select: Effect.fn("LibrarySource.select")(function* (kind) {
        yield* storage.save(
          LIBRARY_SOURCE_KEY,
          kind === "web-api" ? kind : null,
        );
        selected = kind;
        yield* showView;
      }),
      reload: ports.reload,
      keySecret,
      webApi,
      renewWebApi,
      userReturns: returns,
      access: access.current,
      accessChanges: access.changes,
      accessAnswers: access.answers,
      checkAccess: access.check,
      followAccess: access.follow,
      askAccess,
      selectKeySecret,
      turnOn,
      connectZotero,
      syncNow,
      stopSync,
      removeData,
      replaceData,
      otherData: SubscriptionRef.get(otherData),
      otherDataChanges: SubscriptionRef.changes(otherData),
      readOtherData,
      removeOtherData,
      language,
      syncStatus,
      reads,
      kinds: fileSource ? ["file", "web-api"] : ["web-api"],
    });
  }).pipe(withLogCategory("library-source"));

export const LibrarySourceActivity = Context.Reference<{
  readonly began: () => void;
  readonly ended: () => void;
}>("zotlit/library-source/LibrarySourceActivity", {
  defaultValue: () => ({ began: () => {}, ended: () => {} }),
});

type LibrarySourceEnv =
  | AccountZotero
  | DeviceStorage
  | PluginSettings
  | ResourcePackPlatform;

export const layerLibrarySource = (
  ports: LibrarySourcePorts,
): Layer.Layer<
  LibrarySource,
  never,
  LibrarySourceEnv | ReplicaRoot | ZoteroFileSource
> =>
  Layer.effect(
    LibrarySource,
    Effect.gen(function* () {
      const zoteroFileSource = yield* ZoteroFileSource;
      return yield* makeLibrarySource(ports, zoteroFileSource);
    }),
  );

export const layerWebLibrarySource = (
  ports: LibrarySourcePorts,
): Layer.Layer<LibrarySource, never, LibrarySourceEnv | ReplicaRoot> =>
  Layer.effect(LibrarySource, makeLibrarySource(ports, null));
