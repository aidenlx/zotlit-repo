import type { DurableObjectState } from "cloudflare:workers";
import { DurableObject } from "cloudflare:workers";
import {
  Cause,
  Clock,
  Context,
  Effect,
  Exit,
  Layer,
  Result,
  Schema,
  SchemaIssue,
  Scope,
} from "effect";
import { FetchHttpClient } from "effect/http";

import { SOURCE_REPOSITORY } from "@zotlit/config/repositories";
import {
  heldRowStore,
  openPageStore,
  stopOnFailedWrite,
} from "@zotlit/page-store";
import type { HeldRowStore, PageStore, RowStore } from "@zotlit/page-store";
import { durableObjectRowStore } from "@zotlit/page-store/durable-object";
import {
  QUERY_COMMAND,
  QUERY_GUIDE_COMMAND,
  QUERY_SCHEMA_COMMAND,
  QUERY_VALUES_COMMAND,
} from "@zotlit/query-views/worker/item-query/contract.ts";
import type { QueryCliCommand } from "@zotlit/query-views/worker/item-query/contract.ts";
import engineModule from "@zotlit/search-tokenizer/libraries/sqlite-engine.wasm";
import { sqliteWasmTrampolines } from "@zotlit/sqlite/trampolines";
import { loadSqliteWasm } from "@zotlit/sqlite/wasm";
import { MAX_OBJECTS_PER_REQUEST } from "@zotlit/web-library";
import type { WebSyncStatus } from "@zotlit/zotero-reads/contract/web-worker-rpc.ts";
import { Connection } from "@zotlit/zotero-reads/worker/connection.ts";
import { wasmReplicaDriver } from "@zotlit/zotero-reads/worker/replica-driver-wasm.ts";
import type {
  FullTextIndex,
  ReplicaDriver,
} from "@zotlit/zotero-reads/worker/replica-driver.ts";
import { replicaStoreStamp } from "@zotlit/zotero-reads/worker/replica-store.ts";
import {
  layerWebApiSource,
  WebLibrarySync,
} from "@zotlit/zotero-reads/worker/web-api-source.ts";

import type { AnswerSource } from "./answer.ts";
import { answerCli, noCopyAnswer, replicaFailure } from "./answer.ts";
import { BUILD } from "./build.ts";
import type {
  CancelAnswer,
  CliAnswer,
  Copy,
  CostedAnswer,
  InvalidSyncRequest,
  NoCopyStatus,
  ReplicaMethods,
  ReplicaStatus,
  SourceOffer,
  SyncCommand,
} from "./interface.ts";
import {
  CliArguments,
  QUERY_ID_RULE,
  QueryId,
  SyncRequest,
} from "./interface.ts";
import type {
  Lifecycle,
  LifecycleEffect,
  LifecycleEvent,
  Outcome,
  Saved,
  Wakeup,
} from "./lifecycle.ts";
import { noProgress, STOPPED, start, statusOf, step } from "./lifecycle.ts";
import {
  BUDGET_BYTES,
  CACHE_BYTES,
  HELD_LIMIT_BYTES,
  ALARM_LOST_AFTER_MS,
  OUTPUT_GATE_TIMEOUT_MS,
  REQUEST_LIMIT_MS,
  SLICES,
  SPILL_BYTES,
  SYNC_CACHE_BYTES,
} from "./limits.ts";
import { objectQueryStop } from "./query-stop.ts";
import { librarySizeOf, recordReadCost } from "./read-cost.ts";
import type { SliceClock, SlicedFetch, SlicePlan } from "./slices.ts";
import { slicedFetch } from "./slices.ts";

const decodeSyncRequest = Schema.decodeUnknownResult(SyncRequest);
const syncRequestIssues = SchemaIssue.makeFormatterStandardSchemaV1();

const invalidSyncRequest = (issue: SchemaIssue.Issue): InvalidSyncRequest => ({
  state: "invalid-request",
  reason: syncRequestIssues(issue).issues[0]!.message,
});

const decodeCliArguments = Schema.decodeUnknownResult(CliArguments);
const decodeQueryId = Schema.decodeUnknownResult(QueryId);
const decodeReadId = Schema.decodeUnknownResult(Schema.UndefinedOr(QueryId));

const internalError = (command: QueryCliCommand, error: unknown) =>
  Effect.logError("ZotLit Query failed with an internal error").pipe(
    Effect.annotateLogs({ command, cause: Cause.pretty(Cause.die(error)) }),
    Effect.as(replicaFailure(command, "internal-error")),
    Effect.runPromise,
  );

const holdsNoCopy = (status: ReplicaStatus): status is NoCopyStatus =>
  status.state === "never-synced" || status.copy === null;

type Waiter = () => void;

interface Copier {
  readonly held: HeldRowStore;
  readonly pages: PageStore;
  readonly sharedDriver: ReplicaDriver;
  readonly close: () => void;
}

interface Source {
  readonly copier: Copier;
  readonly scope: Scope.Closeable;
  readonly connection: Connection["Service"];
  readonly sync: WebLibrarySync["Service"];
  readonly slices: SlicedFetch;
  readonly syncClock: Clock.Clock | undefined;
  readers: number;
  idle: PromiseWithResolvers<void> | undefined;
  stalledSlices: number;
  progress: string;
  stoppedFor: string | undefined;
}

const STATE_TABLE =
  "create table if not exists replica_state (id integer primary key check (id = 1), outcome text, started integer not null)";

function copyOf(status: WebSyncStatus, syncedAt: string, stamp: number): Copy {
  return {
    syncedAt,
    stamp,
    libraries: status.libraries.flatMap(({ library, committedVersion }) =>
      committedVersion === null
        ? []
        : [
            {
              library: { type: library.type, id: library.id },
              version: committedVersion,
            },
          ],
    ),
  };
}

const readableCopy = (status: WebSyncStatus, before: Copy | null) =>
  status.state === "ready" ? before : null;

function outcomeOf(
  exit: Exit.Exit<void, unknown>,
  status: WebSyncStatus,
  { before, stamp }: { readonly before: Copy | null; readonly stamp: number },
): Outcome {
  const { problem } = status;
  if (Exit.isSuccess(exit) && problem === null)
    return {
      state: "ready",
      copy: copyOf(status, Temporal.Now.instant().toString(), stamp),
    };
  const copy = readableCopy(status, before);
  if (
    problem?._tag === "key-invalid" ||
    problem?._tag === "no-access" ||
    problem?._tag === "account-changed"
  )
    return { state: "refused", reason: problem.message, copy };
  return { state: "failed", reason: problem?.message ?? reasonOf(exit), copy };
}

function reasonOf(exit: Exit.Exit<void, unknown>): string {
  return Exit.isFailure(exit) ? messageOf(Cause.squash(exit.cause)) : STOPPED;
}

function messageOf(error: unknown): string {
  return Error.isError(error) ? error.message : String(error);
}

const limitedFetch =
  (limitMs: number): typeof fetch =>
  (input, init) => {
    const limit = new AbortController();
    setTimeout(() => {
      limit.abort(
        Object.assign(new Error(`Zotero gave no answer in ${limitMs} ms`), {
          name: "TimeoutError",
        }),
      );
    }, limitMs);
    return fetch(input, {
      ...init,
      signal: AbortSignal.any([
        limit.signal,
        ...(init?.signal ? [init.signal] : []),
      ]),
    });
  };

const stopRunningSync = ({ sync }: Source) =>
  Effect.flatMap(sync.status, ({ syncId }) =>
    syncId === null ? Effect.succeed(false) : sync.stopSync(syncId),
  );

const sourceState = ({ sync }: Source) =>
  Effect.runPromise(Effect.map(sync.status, ({ state }) => state));

export interface ReplicaHooks {
  readonly stamp: number;
  readonly requestLimitMs: number;
  readonly read: (answer: Effect.Effect<CliAnswer>) => Effect.Effect<CliAnswer>;
  readonly beforeRead: () => Promise<void>;
  readonly rowStore: (store: RowStore) => RowStore;
  readonly heldLimitBytes: () => number;
  readonly spillBytes: () => number;
  readonly slices: () => SlicePlan;
  readonly syncClock?: (
    scope: Scope.Scope,
  ) => (SliceClock & { clock: Clock.Clock }) | undefined;
  readonly stopSync: (stop: () => Promise<boolean>) => Promise<boolean>;
  readonly confirm: (confirm: () => Promise<void>) => Promise<void>;
  readonly confirmLimitMs: () => number;
  readonly clock: () => number;
  readonly perform: (
    effect: LifecycleEffect<Waiter>,
    perform: () => Promise<void>,
  ) => Promise<void>;
}

const FULL_TEXT: FullTextIndex = { tokenizerVersion: BUILD.tokenizerVersion };

export const STORE_STAMP = replicaStoreStamp(FULL_TEXT);

export const NO_HOOKS: ReplicaHooks = {
  stamp: STORE_STAMP,
  requestLimitMs: REQUEST_LIMIT_MS,
  read: (answer) => answer,
  beforeRead: () => Promise.resolve(),
  rowStore: (store) => store,
  heldLimitBytes: () => HELD_LIMIT_BYTES,
  spillBytes: () => SPILL_BYTES,
  slices: () => SLICES,
  stopSync: (stop) => stop(),
  confirm: (confirm) => confirm(),
  confirmLimitMs: () => OUTPUT_GATE_TIMEOUT_MS,
  clock: () => Temporal.Now.instant().epochMilliseconds,
  perform: (_effect, perform) => perform(),
};

export interface ReplicaEnv {
  /** The address of the Zotero Web API. Without it, `https://api.zotero.org`. */
  readonly ZOTERO_API_BASE_URL?: string;
}

export class Replica
  extends DurableObject<ReplicaEnv>
  implements ReplicaMethods
{
  #life: Lifecycle<Waiter>;
  #effects: Promise<unknown> = Promise.resolve();
  #copier: Copier | undefined;
  #source: Source | undefined;
  #unconfirmed = false;
  #confirming: Promise<void> = Promise.resolve();
  #alarmAt = 0;
  readonly #reads = new Map<string, { cancelled: boolean }>();
  #readsStarted = 0;
  #readsRunning = 0;
  readonly #hooks: ReplicaHooks;
  readonly #stamp: number;

  constructor(
    ctx: DurableObjectState,
    env: ReplicaEnv,
    hooks: ReplicaHooks = NO_HOOKS,
  ) {
    super(ctx, env);
    this.#hooks = hooks;
    this.#stamp = hooks.stamp;
    this.#makeStateTable();
    const { life, effects } = start<Waiter>(this.#saved(), this.#stamp);
    this.#life = life;
    this.#run(effects);
    void this.ctx.blockConcurrencyWhile(() => this.#effects);
  }

  static sourceOpen(replica: Replica): boolean {
    return replica.#source !== undefined;
  }

  #rowStore(): RowStore {
    const stop = () =>
      this.ctx.abort(
        "A write of the copy failed: the object starts again from its last write",
      );
    let rows: RowStore;
    try {
      rows = durableObjectRowStore(this.ctx.storage);
    } catch {
      return stop();
    }
    const store = stopOnFailedWrite(this.#hooks.rowStore(rows), stop);
    const marked =
      <A extends unknown[]>(write: (...args: A) => void) =>
      (...args: A) => {
        this.#unconfirmed = true;
        write(...args);
      };
    return {
      ...store,
      writeSettings: marked((settings) => store.writeSettings(settings)),
      writeFile: marked((file, facts) => store.writeFile(file, facts)),
      deleteFile: marked((file) => store.deleteFile(file)),
      writeChunk: marked((file, chunk) => store.writeChunk(file, chunk)),
      deleteChunks: marked((file, from) => store.deleteChunks(file, from)),
      writeStaged: marked((file, staged) => store.writeStaged(file, staged)),
      deleteStaged: marked((file) => store.deleteStaged(file)),
    };
  }

  #confirmed(): Promise<void> {
    if (this.#unconfirmed) {
      this.#unconfirmed = false;
      this.#confirming = this.#confirm();
    }
    return this.#confirming;
  }

  async #confirm(): Promise<void> {
    const confirmed = await Effect.runPromiseExit(
      Effect.promise(() =>
        this.#hooks.confirm(() => this.ctx.storage.sync()),
      ).pipe(Effect.timeout(this.#hooks.confirmLimitMs())),
    );
    if (Exit.isFailure(confirmed))
      this.ctx.abort(
        `A write of the copy got no confirm: the object starts again from its last write. ${messageOf(Cause.squash(confirmed.cause))}`,
      );
  }

  async #perform(effect: LifecycleEffect<Waiter>): Promise<void> {
    switch (effect.type) {
      case "save":
        return this.#save(effect.saved);
      case "set-alarm":
        return this.#setAlarm();
      case "start-sync":
        return this.#startSync(effect.request, effect.before);
      case "open-slice":
        return this.#openSlice();
      case "close-source":
      case "stop-sync":
        return this.#closeSource();
      case "delete-all":
        await this.#deleteAll();
        return this.#dispatch({ type: "erased" });
      case "check-copy":
        return this.#checkCopy();
      case "answer":
        for (const waiter of effect.waiters) waiter();
    }
  }

  #setAlarm(): Promise<void> {
    this.#alarmAt = Math.max(this.#hooks.clock(), this.#alarmAt) + 1;
    return this.ctx.storage.setAlarm(this.#alarmAt);
  }

  async sync(input: unknown): Promise<ReplicaStatus | InvalidSyncRequest> {
    const request = decodeSyncRequest(input);
    if (Result.isFailure(request))
      return invalidSyncRequest(request.failure.issue);
    await this.#ask((waiter) => ({
      type: "sync",
      request: request.success,
      waiter,
    }));
    return this.status();
  }

  alarm(): Promise<void> {
    return this.#ask((waiter) => ({ type: "alarm", waiter }));
  }

  status(): Promise<ReplicaStatus> {
    return this.#admit((status) => this.#withProgress(status));
  }

  query(input: unknown, id?: unknown): Promise<CliAnswer>;
  query(
    input: unknown,
    id: unknown,
    options: { readonly cost: true },
  ): Promise<CostedAnswer>;
  async query(
    input: unknown,
    id?: unknown,
    options?: { readonly cost: true },
  ): Promise<CliAnswer | CostedAnswer> {
    const read = await this.#read(
      { command: QUERY_COMMAND, input, id },
      answerCli.query,
    );
    return options?.cost === true ? read : read.answer;
  }

  values(input: unknown, id?: unknown): Promise<CliAnswer>;
  values(
    input: unknown,
    id: unknown,
    options: { readonly cost: true },
  ): Promise<CostedAnswer>;
  async values(
    input: unknown,
    id?: unknown,
    options?: { readonly cost: true },
  ): Promise<CliAnswer | CostedAnswer> {
    const read = await this.#read(
      { command: QUERY_VALUES_COMMAND, input, id },
      answerCli.values,
    );
    return options?.cost === true ? read : read.answer;
  }

  async schema(input: unknown, id?: unknown): Promise<CliAnswer> {
    const { answer } = await this.#read(
      { command: QUERY_SCHEMA_COMMAND, input, id },
      answerCli.schema,
    );
    return answer;
  }

  async cancel(input: unknown): Promise<CancelAnswer> {
    const id = decodeQueryId(input);
    if (Result.isFailure(id))
      return { state: "invalid-request", reason: QUERY_ID_RULE };
    const read = this.#reads.get(id.success);
    if (read === undefined) return { state: "not-running" };
    read.cancelled = true;
    return { state: "stopping" };
  }

  guide(input: unknown): Promise<CliAnswer> {
    return this.#answer(QUERY_GUIDE_COMMAND, input, (args) =>
      Effect.runPromise(answerCli.guide(args)),
    );
  }

  erase(): Promise<void> {
    return this.#ask((waiter) => ({ type: "erase", waiter }));
  }

  async source(): Promise<SourceOffer> {
    return {
      repository: `https://github.com/${SOURCE_REPOSITORY}`,
      commit: BUILD.commit,
    };
  }

  #ask(event: (waiter: Waiter) => LifecycleEvent<Waiter>): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>();
    this.#dispatch(event(resolve));
    return promise;
  }

  #dispatch(event: LifecycleEvent<Waiter>): void {
    const { life, effects } = step(this.#life, event);
    this.#life = life;
    this.#run(effects);
  }

  #run(effects: readonly LifecycleEffect<Waiter>[]): void {
    for (const effect of effects)
      this.#inOrder(() =>
        this.#hooks.perform(effect, () => this.#perform(effect)),
      ).catch((error: unknown) => this.#fail(error));
  }

  #inOrder<T>(task: () => Promise<T>): Promise<T> {
    const done = this.#effects.then(task);
    this.#effects = done.catch(() => undefined);
    return done;
  }

  #fail(error: unknown): never {
    return this.ctx.abort(
      `A step of the replica failed: the object starts again from its last write. ${messageOf(error)}`,
    );
  }

  async #restoreAlarm(wakeup: Wakeup): Promise<void> {
    const at = await this.ctx.storage.getAlarm();
    if (this.#life.phase !== "waiting" || this.#life.wakeup !== wakeup) return;
    if (at === null || at < this.#hooks.clock() - ALARM_LOST_AFTER_MS)
      await this.#setAlarm();
  }

  #admit<T>(accept: (status: ReplicaStatus) => Promise<T>): Promise<T> {
    const life = this.#life;
    const status = statusOf(life);
    if (life.phase !== "waiting" && holdsNoCopy(status)) return accept(status);
    return this.#inOrder(async () => {
      if (life.phase === "waiting")
        await this.#restoreAlarm(life.wakeup).catch((error: unknown) =>
          this.#fail(error),
        );
      const now = statusOf(this.#life);
      return accept(now.state === "never-synced" ? status : now);
    });
  }

  async #withProgress<S extends ReplicaStatus>(status: S): Promise<S> {
    const source = this.#source;
    if (status.state !== "syncing" || source === undefined) return status;
    const { progress } = await Effect.runPromise(source.sync.status);
    return { ...status, progress };
  }

  #makeStateTable(): void {
    this.ctx.storage.sql.exec(STATE_TABLE);
  }

  #saved(): Saved {
    const [row] = this.ctx.storage.sql
      .exec("select outcome, started from replica_state")
      .toArray();
    const outcome = row?.outcome;
    return {
      outcome:
        typeof outcome === "string" && outcome !== ""
          ? (JSON.parse(outcome) as Outcome)
          : null,
      started: Number(row?.started ?? 0) === 1,
    };
  }

  #save({ outcome, started }: Saved): void {
    this.ctx.storage.sql.exec(
      "insert into replica_state (id, outcome, started) values (1, ?, ?) on conflict (id) do update set outcome = excluded.outcome, started = excluded.started",
      outcome === null ? "" : JSON.stringify(outcome),
      started ? 1 : 0,
    );
  }

  async #deleteAll(): Promise<void> {
    this.#copier?.close();
    this.#copier = undefined;
    await this.ctx.storage.deleteAll();
    this.#makeStateTable();
  }

  async #openCopier(): Promise<Copier> {
    const held = heldRowStore(this.#rowStore(), {
      limitBytes: this.#hooks.heldLimitBytes(),
    });
    const pages = openPageStore(held, {
      cacheBytes: CACHE_BYTES,
      spillBytes: this.#hooks.spillBytes(),
      commitBytes: HELD_LIMIT_BYTES,
      onFailedCommit: () =>
        this.ctx.abort(
          "A commit of the copy failed: the object starts again from its last write",
        ),
    });
    const engine = await loadSqliteWasm({
      wasm: engineModule,
      storage: "custom",
      install: pages.install,
      trampolines: sqliteWasmTrampolines,
    });
    const driver = wasmReplicaDriver(engine, FULL_TEXT);
    return {
      held,
      pages,
      sharedDriver: { ...driver, close: () => undefined },
      close: driver.close,
    };
  }

  async #openSource(request: SyncCommand | undefined): Promise<Source> {
    this.#copier ??= await this.#openCopier();
    const copier = this.#copier;
    const scope = Scope.makeUnsafe();
    const syncClock = this.#hooks.syncClock?.(scope);
    const limited = limitedFetch(this.#hooks.requestLimitMs);
    const slices = slicedFetch(
      async (input, init) => {
        await this.#confirmed();
        return limited(input, init);
      },
      this.#hooks.slices(),
      {
        ...syncClock,
        rows: () => copier.held.rows.read + copier.held.rows.written,
      },
    );
    const layer = layerWebApiSource({
      driver: Effect.succeed(copier.sharedDriver),
      initial: {
        source: "web-api",
        poolDirectory: "/replica",
        ...(this.env.ZOTERO_API_BASE_URL !== undefined && {
          baseUrl: this.env.ZOTERO_API_BASE_URL,
        }),
        ...(request === undefined
          ? { apiKey: null }
          : {
              apiKey: request.apiKey,
              consentedUserID: request.userID,
            }),
        logLevel: null,
      },
      objectsPerRequest: MAX_OBJECTS_PER_REQUEST,
      budgetBytes: BUDGET_BYTES,
      syncOnOpen: false,
      slicing: { sliceMillis: 0 },
      betweenSlices: Effect.promise(async () => {
        await this.#confirmed();
        await slices.pause();
      }),
    }).pipe(
      Layer.provide(
        FetchHttpClient.layer.pipe(
          Layer.provide(Layer.succeed(FetchHttpClient.Fetch, slices.fetch)),
        ),
      ),
    );
    const built = await Effect.runPromise(Layer.buildWithScope(layer, scope));
    return {
      copier,
      scope,
      connection: Context.get(built, Connection),
      sync: Context.get(built, WebLibrarySync),
      slices,
      syncClock: syncClock?.clock,
      readers: 0,
      idle: undefined,
      stalledSlices: 0,
      progress: "null",
      stoppedFor: undefined,
    };
  }

  async #closeSource(): Promise<void> {
    const source = this.#source;
    if (source === undefined) return;
    this.#source = undefined;
    source.slices.close();
    await Effect.runPromise(stopRunningSync(source));
    while (source.readers > 0) {
      source.idle = Promise.withResolvers();
      await source.idle.promise;
    }
    await Effect.runPromise(Scope.close(source.scope, Exit.void));
  }

  async #checkCopy(): Promise<void> {
    const source = await this.#openSource(undefined);
    try {
      await this.#holdsCopy(source);
    } finally {
      await Effect.runPromise(Scope.close(source.scope, Exit.void));
    }
  }

  async #holdsCopy(source: Source): Promise<boolean> {
    if ((await sourceState(source)) !== "loading") return true;
    this.#dispatch({ type: "copy-lost" });
    return false;
  }

  async #borrowSource(): Promise<Source | NoCopyStatus> {
    if (
      this.#source !== undefined &&
      this.#life.phase === "idle" &&
      (await sourceState(this.#source)) === "degraded"
    )
      await this.#closeSource();
    this.#source ??= await this.#openSource(undefined);
    const source = this.#source;
    if (await this.#holdsCopy(source)) {
      source.readers++;
      return source;
    }
    const status = statusOf(this.#life);
    if (!holdsNoCopy(status))
      throw new Error("The store holds no copy, and the status names one");
    return status;
  }

  async #answer(
    command: QueryCliCommand,
    input: unknown,
    answer: (args: CliArguments) => Promise<CliAnswer>,
  ): Promise<CliAnswer> {
    const args = decodeCliArguments(input);
    if (Result.isFailure(args))
      return replicaFailure(command, "invalid-argument");
    try {
      return await answer(args.success);
    } catch (error) {
      return internalError(command, error);
    }
  }

  async #read(
    {
      command,
      input,
      id: idInput,
    }: {
      readonly command: QueryCliCommand;
      readonly input: unknown;
      readonly id: unknown;
    },
    answer: (
      args: CliArguments,
      source: AnswerSource,
    ) => Effect.Effect<CliAnswer>,
  ): Promise<CostedAnswer> {
    const cost = recordReadCost(() => this.#copier?.held.rows.read ?? 0);
    const costed = (answer: CliAnswer) => ({ answer, cost: cost.cost() });
    const decoded = decodeReadId(idInput);
    if (Result.isFailure(decoded))
      return costed(replicaFailure(command, "invalid-id"));
    const id = decoded.success;
    if (id !== undefined && this.#reads.has(id))
      return costed(replicaFailure(command, "query-id-in-use"));
    const read = { cancelled: false };
    const stop = () => objectQueryStop(() => read.cancelled);
    if (id !== undefined) this.#reads.set(id, read);
    const sourceBefore = this.#source;
    const readsBefore = ++this.#readsStarted;
    const alone = this.#readsRunning++ === 0;
    const syncing = () => statusOf(this.#life).state === "syncing";
    const besideSync = syncing();
    try {
      const answered = await this.#answer(command, input, async (args) => {
        const source = await this.#admit(async (status) =>
          holdsNoCopy(status) ? status : this.#borrowSource(),
        );
        if ("state" in source)
          return noCopyAnswer(command, await this.#withProgress(source));
        try {
          cost.note({
            opened: source !== sourceBefore,
            librarySize: await Effect.runPromise(
              librarySizeOf(source.connection),
            ),
          });
          await this.#hooks.beforeRead();
          return await Effect.runPromise(
            this.#hooks.read(
              answer(args, {
                connection: source.connection,
                budgetBytes: BUDGET_BYTES,
                stop,
                pluginVersion: BUILD.pluginVersion,
                cost,
              }),
            ),
          );
        } finally {
          source.readers--;
          if (source.readers === 0) source.idle?.resolve();
        }
      });
      if (besideSync || syncing()) cost.note({ beside: "sync" });
      else if (!alone || this.#readsStarted !== readsBefore)
        cost.note({ beside: "read" });
      return costed(answered);
    } finally {
      this.#readsRunning--;
      if (id !== undefined) this.#reads.delete(id);
    }
  }

  async #startSync(request: SyncCommand, before: Copy | null): Promise<void> {
    await this.#closeSource();
    const source = await this.#openSource(request);
    this.#source = source;
    this.#sync(source, before).then(
      (outcome) => this.#dispatch({ type: "synced", outcome }),
      (error: unknown) => this.#fail(error),
    );
    this.#watchSlice(source);
  }

  #openSlice(): void {
    const source = this.#source;
    if (source === undefined) throw new Error("No sync runs for this slice");
    this.#watchSlice(source);
  }

  #watchSlice(source: Source): void {
    const plan = this.#hooks.slices();
    source.slices
      .open()
      .then(async ({ answered, rows }) => {
        const { progress } = await Effect.runPromise(source.sync.status);
        if (this.#source !== source) return;
        const moved =
          answered > 0 ||
          rows > 0 ||
          JSON.stringify(progress) !== source.progress;
        source.progress = JSON.stringify(progress);
        source.stalledSlices = moved ? 0 : source.stalledSlices + 1;
        if (source.stalledSlices >= plan.slicesWithoutProgress) {
          source.stoppedFor = noProgress(source.stalledSlices * plan.wallMs);
          if (
            await this.#hooks.stopSync(() =>
              Effect.runPromise(stopRunningSync(source)),
            )
          )
            return;
          source.stoppedFor = undefined;
          if (source.stalledSlices >= 2 * plan.slicesWithoutProgress)
            return this.ctx.abort(
              noProgress(source.stalledSlices * plan.wallMs),
            );
        }
        source.copier.held.flush();
        this.#dispatch({ type: "sliced" });
      })
      .catch((error: unknown) => this.#fail(error));
  }

  async #sync(source: Source, before: Copy | null): Promise<Outcome> {
    const { connection, sync, copier } = source;
    copier.pages.setCacheBytes(SYNC_CACHE_BYTES);
    try {
      const exit = await Effect.runPromiseExit(
        source.syncClock === undefined
          ? connection.refresh
          : Effect.provideService(
              connection.refresh,
              Clock.Clock,
              source.syncClock,
            ),
      );
      const status = await Effect.runPromise(sync.status);
      copier.held.flush();
      await this.#confirmed();
      const outcome = outcomeOf(exit, status, { before, stamp: this.#stamp });
      return source.stoppedFor === undefined || outcome.state === "ready"
        ? outcome
        : {
            state: "failed",
            reason: source.stoppedFor,
            copy: readableCopy(status, before),
          };
    } finally {
      copier.pages.setCacheBytes(CACHE_BYTES);
    }
  }
}
