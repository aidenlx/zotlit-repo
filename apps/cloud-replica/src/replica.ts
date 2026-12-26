import type { DurableObjectState } from "cloudflare:workers";
import { DurableObject } from "cloudflare:workers";
import {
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
import { SecureRandom } from "effect/crypto";
import { FetchHttpClient } from "effect/http";

import { SOURCE_REPOSITORY } from "@zotlit/config/repositories";
import type { ZoteroDatabase } from "@zotlit/db";
import { RECORD_VERSION } from "@zotlit/db/pdf-record";
import {
  heldRowStore,
  openPageStore,
  stopOnFailedWrite,
} from "@zotlit/page-store";
import type { HeldRowStore, PageStore, RowStore } from "@zotlit/page-store";
import {
  durableObjectRowStore,
  storageHasFile,
} from "@zotlit/page-store/durable-object";
import {
  QUERY_COMMAND,
  QUERY_GUIDE_COMMAND,
  QUERY_SCHEMA_COMMAND,
  QUERY_VALUES_COMMAND,
} from "@zotlit/query-views/worker/item-query/contract.ts";
import { PDF_READ_COMMAND } from "@zotlit/query-views/worker/pdf-read/contract.ts";
import engineModule from "@zotlit/search-tokenizer/libraries/sqlite-engine.wasm";
import { failureFacts } from "@zotlit/shared/log-text";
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

import type { AnswerSource, ReplicaCommand } from "./answer.ts";
import { answerCli, noCopyAnswer, replicaFailure } from "./answer.ts";
import { BUILD } from "./build.ts";
import type {
  CancelAnswer,
  CliAnswer,
  Copy,
  CostedAnswer,
  InvalidSyncRequest,
  NoCopyStatus,
  PdfPageAnswer,
  PdfTextCheckAnswer,
  PdfTextKeepAnswer,
  PdfTextRefusal,
  PdfTextState,
  ReplicaMethods,
  ReplicaStatus,
  SourceOffer,
  SyncCommand,
} from "./interface.ts";
import {
  CliArguments,
  PdfPageSearch,
  PdfTextCheck,
  PdfTextUpload,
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
  INDEX_SLICE_ROWS,
  ALARM_LOST_AFTER_MS,
  OUTPUT_GATE_TIMEOUT_MS,
  REQUEST_LIMIT_MS,
  SLICES,
  SPILL_BYTES,
  SYNC_CACHE_BYTES,
  WIPE_STEP_BYTES,
} from "./limits.ts";
import { searchPages } from "./page-search.ts";
import type { PdfTextFile } from "./pdf-text-file.ts";
import {
  openPdfTextFile,
  PDF_TEXT_FILE,
  refusalOfParts,
} from "./pdf-text-file.ts";
import type { PdfTextsToRead } from "./pdf-text-reads.ts";
import { objectQueryStop, pause } from "./query-stop.ts";
import { librarySizeOf, recordReadCost } from "./read-cost.ts";
import type { SliceClock, SlicedFetch, SlicePlan } from "./slices.ts";
import { slicedFetch } from "./slices.ts";

const decodeSyncRequest = Schema.decodeUnknownResult(SyncRequest);
const decodePdfTextUpload = Schema.decodeUnknownResult(PdfTextUpload);
const decodePdfTextCheck = Schema.decodeUnknownResult(PdfTextCheck);
const decodePdfPageSearch = Schema.decodeUnknownResult(PdfPageSearch);
const requestIssues = SchemaIssue.makeFormatterStandardSchemaV1();

const invalidRequest = (issue: SchemaIssue.Issue): InvalidSyncRequest => ({
  state: "invalid-request",
  reason: requestIssues(issue).issues[0]!.message,
});

const decodeCliArguments = Schema.decodeUnknownResult(CliArguments);
const decodeQueryId = Schema.decodeUnknownResult(QueryId);
const decodeReadId = Schema.decodeUnknownResult(Schema.UndefinedOr(QueryId));

const internalError = (command: ReplicaCommand, error: unknown) =>
  Effect.logError("ZotLit Query failed with an internal error").pipe(
    Effect.annotateLogs({ command, failure: failureFacts(error) }),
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

interface OpenPdfTexts {
  readonly file: PdfTextFile;
  matched: boolean;
  readsEnded: Promise<unknown>;
}

const NO_PDF_TEXTS = { texts: 0, unindexed: 0, bytes: 0 };
const NO_PDF_PAGES: PdfPageAnswer = {
  state: "searched",
  hits: [],
  index: { state: { _tag: "Ready", updating: false }, cut: false },
};

const STATE_TABLE =
  "create table if not exists replica_state (id integer primary key check (id = 1), outcome text, started integer not null)";
const PDF_TEXT_STATE_TABLE =
  "create table if not exists pdf_text_state (id integer primary key check (id = 1), sync_id text not null)";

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
  return Exit.isFailure(exit) ? failureFacts(exit.cause).errors : STOPPED;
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
  readonly indexSliceRows: () => number;
  readonly syncClock?: (
    scope: Scope.Scope,
  ) => (SliceClock & { clock: Clock.Clock }) | undefined;
  readonly stopSync: (stop: () => Promise<boolean>) => Promise<boolean>;
  readonly confirm: (confirm: () => Promise<void>) => Promise<void>;
  readonly confirmLimitMs: () => number;
  readonly betweenPurgeSteps: () => Promise<void>;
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
  indexSliceRows: () => INDEX_SLICE_ROWS,
  stopSync: (stop) => stop(),
  confirm: (confirm) => confirm(),
  confirmLimitMs: () => OUTPUT_GATE_TIMEOUT_MS,
  betweenPurgeSteps: () => Promise.resolve(),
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
  #pdfTexts: OpenPdfTexts | undefined;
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
    this.#makeStateTables();
    const { life, effects } = start<Waiter>(this.#saved(), this.#stamp);
    this.#life = life;
    this.#run(effects);
    const started = this.#effects;
    void this.ctx.blockConcurrencyWhile(() => started);
    if (this.#pdfTextSync() === undefined)
      this.#inOrder(() => this.#removePdfTexts()).catch((error: unknown) =>
        this.#fail(error),
      );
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
      rows = durableObjectRowStore(this.ctx.storage, {
        wipedFile: PDF_TEXT_FILE,
      });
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
      writeMove: marked((file, move) => store.writeMove(file, move)),
      deleteSegment: marked((file, segment) =>
        store.deleteSegment(file, segment),
      ),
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
        `A write of the copy got no confirm: the object starts again from its last write. ${failureFacts(confirmed.cause).errors}`,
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
      case "match-pdf-texts":
        return this.#matchAfterSync();
      case "index-pdf-texts":
        return this.#openIndexSlice();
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
    if (Result.isFailure(request)) return invalidRequest(request.failure.issue);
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

  query(input: unknown, id?: unknown): Promise<CostedAnswer> {
    return this.#read(
      {
        command: QUERY_COMMAND,
        input,
        id,
        readsPdfTexts: (args) => args["search-in"] !== undefined,
      },
      answerCli.query,
    );
  }

  values(input: unknown, id?: unknown): Promise<CostedAnswer> {
    return this.#read(
      { command: QUERY_VALUES_COMMAND, input, id },
      answerCli.values,
    );
  }

  async schema(input: unknown, id?: unknown): Promise<CliAnswer> {
    const { answer } = await this.#read(
      { command: QUERY_SCHEMA_COMMAND, input, id },
      answerCli.schema,
    );
    return answer;
  }

  async read(input: unknown): Promise<CliAnswer> {
    const { answer } = await this.#read(
      { command: PDF_READ_COMMAND, input, readsPdfTexts: () => true },
      answerCli.read,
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

  startPdfTexts(): Promise<string> {
    return this.#inOrder(async () => {
      const running = this.#pdfTextSync();
      if (running !== undefined) return running;
      const syncId = SecureRandom.uuidV4Unsafe();
      this.ctx.storage.sql.exec(
        "insert into pdf_text_state (id, sync_id) values (1, ?)",
        syncId,
      );
      return syncId;
    });
  }

  async pdfTexts(): Promise<PdfTextState> {
    await this.#admit(() => Promise.resolve());
    return this.#inOrder(async () => {
      const syncId = this.#pdfTextSync();
      if (syncId === undefined) return { state: "off" };
      const counts = this.#hasPdfTextFile()
        ? (await this.#openPdfTexts()).file.counts()
        : NO_PDF_TEXTS;
      return {
        state: "on",
        syncId,
        recordVersion: RECORD_VERSION,
        ...counts,
      };
    });
  }

  async missingPdfTexts(
    syncId: unknown,
    recordVersion: unknown,
    holders: unknown,
  ): Promise<PdfTextCheckAnswer> {
    const check = decodePdfTextCheck({ syncId, recordVersion, holders });
    if (Result.isFailure(check)) return invalidRequest(check.failure.issue);
    return this.#onPdfTexts(check.success, async (file, library) =>
      file.check(library, check.success.holders),
    );
  }

  async keepPdfText(input: unknown): Promise<PdfTextKeepAnswer> {
    const upload = decodePdfTextUpload(input);
    if (Result.isFailure(upload)) return invalidRequest(upload.failure.issue);
    return this.#onPdfTexts(upload.success, async (file, library) => {
      const refusal = refusalOfParts(upload.success.parts);
      if (refusal !== null) return refusal;
      const answer = await this.#runSteps(file.keep(library, upload.success));
      if (answer.state === "kept") this.#dispatch({ type: "index-due" });
      return answer;
    });
  }

  async searchPdfPages(input: unknown): Promise<PdfPageAnswer> {
    const request = decodePdfPageSearch(input);
    if (Result.isFailure(request)) return invalidRequest(request.failure.issue);
    const search = await this.#admit((status) =>
      this.#openSearch(status, request.success),
    );
    return "answer" in search ? search.answer : search;
  }

  endPdfTexts(): Promise<void> {
    return this.#inOrder(async () => {
      this.ctx.storage.sql.exec("delete from pdf_text_state");
      await this.#hooks.betweenPurgeSteps();
      await this.#removePdfTexts();
      await this.#confirmed();
    }).catch((error: unknown) => this.#fail(error));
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
      `A step of the replica failed: the object starts again from its last write. ${failureFacts(error).errors}`,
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

  #makeStateTables(): void {
    this.ctx.storage.sql.exec(STATE_TABLE);
    this.ctx.storage.sql.exec(PDF_TEXT_STATE_TABLE);
  }

  #pdfTextSync(): string | undefined {
    const [row] = this.ctx.storage.sql
      .exec("select sync_id from pdf_text_state")
      .toArray();
    return row && String(row.sync_id);
  }

  #hasPdfTextFile(): boolean {
    return this.#copier === undefined
      ? storageHasFile(this.ctx.storage, PDF_TEXT_FILE)
      : this.#copier.held.readFile(PDF_TEXT_FILE) !== undefined;
  }

  async #openPdfTexts() {
    this.#copier ??= await this.#openCopier();
    if (this.#pdfTexts !== undefined) return this.#pdfTexts;
    const { sharedDriver } = this.#copier;
    let file = openPdfTextFile(sharedDriver);
    if (file.hasOtherVersion()) {
      file.close();
      await this.#removePdfTexts();
      file = openPdfTextFile(sharedDriver);
    }
    this.#pdfTexts = { file, matched: false, readsEnded: Promise.resolve() };
    if (file.counts().unindexed > 0) this.#dispatch({ type: "index-due" });
    return this.#pdfTexts;
  }

  async #openIndexSlice(): Promise<void> {
    const texts = this.#hasPdfTextFile()
      ? await this.#openPdfTexts()
      : undefined;
    this.#indexSlice(texts)
      .then((isComplete) => this.#dispatch({ type: "indexed", isComplete }))
      .catch((error: unknown) => this.#fail(error));
  }

  async #indexSlice(texts: OpenPdfTexts | undefined): Promise<boolean> {
    if (texts === undefined) return true;
    const { held } = this.#copier!;
    const rowsDone = () => held.rows.read + held.rows.written;
    let rowsLeft = this.#hooks.indexSliceRows();
    const steps = texts.file.index();
    while (this.#pdfTexts === texts && this.#life.phase === "indexing") {
      const rowsBefore = rowsDone();
      const isComplete = steps.next().done === true;
      rowsLeft -= rowsDone() - rowsBefore;
      if (isComplete || rowsLeft <= 0) {
        held.flush();
        await this.#confirmed();
        return isComplete;
      }
      await this.#confirmed();
      await Effect.runPromise(pause);
    }
    return true;
  }

  async #openSearch(
    status: ReplicaStatus,
    request: PdfPageSearch,
  ): Promise<PdfPageAnswer | { readonly answer: Promise<PdfPageAnswer> }> {
    const texts = await this.#openTextsToRead(status);
    if (texts === "off") return { state: texts };
    if (holdsNoCopy(status)) return { state: "not-in-copy" };
    if (texts === "none") return NO_PDF_PAGES;
    const source = await this.#borrowSource();
    if ("state" in source) return { state: "not-in-copy" };
    const answer = Effect.runPromise(
      Effect.scoped(
        Effect.flatMap(source.connection.borrow, (library) =>
          Effect.promise(() => this.#searchPages({ library, texts }, request)),
        ),
      ),
    ).finally(() => this.#returnSource(source));
    return { answer };
  }

  async #searchPages(
    { library, texts }: { library: ZoteroDatabase; texts: OpenPdfTexts },
    request: PdfPageSearch,
  ): Promise<PdfPageAnswer> {
    const { promise: ended, resolve: end } = Promise.withResolvers<void>();
    const held = this.#holdTexts(texts, library, ended);
    if (typeof held === "string") return { state: held };
    try {
      await this.#hooks.beforeRead();
      return await Effect.runPromise(
        searchPages({ library, texts: held }, request),
      );
    } finally {
      end();
    }
  }

  async #openTextsToRead(
    status: ReplicaStatus,
  ): Promise<OpenPdfTexts | "off" | "none"> {
    if (this.#pdfTextSync() === undefined) return "off";
    if (holdsNoCopy(status) || !this.#hasPdfTextFile()) return "none";
    if (status.state !== "syncing")
      await this.#withPdfTexts(status, () => Promise.resolve());
    return this.#openPdfTexts();
  }

  /** Call it with the library that the read borrowed: a purge waits for `ended`, so the read then waits for no slice of a sync. */
  #holdTexts(
    texts: OpenPdfTexts,
    library: ZoteroDatabase,
    ended: Promise<void>,
  ) {
    if (this.#pdfTexts !== texts) return "off";
    if (!texts.file.isMatchedTo(library)) return "busy";
    texts.readsEnded = Promise.allSettled([texts.readsEnded, ended]);
    return texts.file.held;
  }

  async #removePdfTexts(): Promise<void> {
    const texts = this.#pdfTexts;
    this.#pdfTexts = undefined;
    await texts?.readsEnded;
    texts?.file.close();
    if (!this.#hasPdfTextFile()) return;
    this.#copier ??= await this.#openCopier();
    const { held, sharedDriver } = this.#copier;
    const { chunkSize } = held.readSettings()!;
    const step = WIPE_STEP_BYTES / chunkSize;
    const chunks = Math.ceil(held.readFile(PDF_TEXT_FILE)!.size / chunkSize);
    const opensAfterStop = this.#pdfTextSync() !== undefined;
    if (opensAfterStop) held.writeFile(PDF_TEXT_FILE, { size: 0 });
    for (let from = chunks - step; from > 0; from -= step) {
      held.deleteChunks(PDF_TEXT_FILE, from);
      held.flush();
      await this.#confirmed();
    }
    sharedDriver.remove(PDF_TEXT_FILE);
    held.flush();
  }

  async #runSteps<A>(steps: Generator<void, A>): Promise<A> {
    for (;;) {
      const step = steps.next();
      if (step.done) {
        this.#copier?.held.flush();
        await this.#confirmed();
        return step.value;
      }
      await this.#confirmed();
    }
  }

  #onPdfTexts<A>(
    call: { readonly syncId: string; readonly recordVersion: number },
    use: (file: PdfTextFile, library: ZoteroDatabase) => Promise<A>,
  ): Promise<A | PdfTextRefusal> {
    return this.#admit(async (status) => {
      if (call.syncId !== this.#pdfTextSync()) return { state: "off" };
      if (call.recordVersion !== RECORD_VERSION) return { state: "version" };
      if (status.state === "syncing") return { state: "busy" };
      return this.#withPdfTexts(status, use);
    });
  }

  async #withPdfTexts<A>(
    status: ReplicaStatus,
    use: (file: PdfTextFile, library: ZoteroDatabase) => Promise<A>,
  ): Promise<A | PdfTextRefusal> {
    const source = holdsNoCopy(status) ? status : await this.#borrowSource();
    if ("state" in source) return { state: "not-in-copy" };
    try {
      const texts = await this.#openPdfTexts();
      return await Effect.runPromise(
        Effect.scoped(
          Effect.flatMap(source.connection.borrow, (library) =>
            Effect.promise(async () => {
              if (!texts.matched) {
                await this.#runSteps(texts.file.match(library));
                texts.matched = true;
              }
              return use(texts.file, library);
            }),
          ),
        ),
      );
    } finally {
      this.#returnSource(source);
    }
  }

  async #matchAfterSync(): Promise<void> {
    if (!this.#hasPdfTextFile()) return;
    const texts = await this.#openPdfTexts();
    texts.matched = false;
    await this.#withPdfTexts(statusOf(this.#life), () => Promise.resolve());
    this.#dispatch({ type: "index-due" });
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
    this.#pdfTexts = undefined;
    await this.ctx.storage.deleteAll();
    this.#makeStateTables();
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
    const driver = wasmReplicaDriver(engine, {
      ...FULL_TEXT,
      pages: {
        prepareCommit: () => {
          const prepared = pages.prepareCommit();
          if (prepared) held.flush();
          return prepared;
        },
        moveCommitted: pages.moveCommitted,
      },
    });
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
        ...(request !== undefined && {
          apiKey: request.apiKey,
          consentedUserID: request.userID,
        }),
        logLevel: null,
      },
      objectsPerRequest: MAX_OBJECTS_PER_REQUEST,
      budgetBytes: BUDGET_BYTES,
      syncOnOpen: false,
      observer: {
        staged: () => undefined,
        applied: () => {
          if (!holdsNoCopy(statusOf(this.#life)))
            copier.pages.setCacheBytes(CACHE_BYTES);
        },
      },
      slicing: { sliceMillis: 0 },
      betweenSlices: Effect.andThen(
        Effect.promise(async () => {
          await this.#confirmed();
          await slices.pause();
        }),
        pause,
      ),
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

  #returnSource(source: Source): void {
    source.readers--;
    if (source.readers === 0) source.idle?.resolve();
  }

  async #answer(
    command: ReplicaCommand,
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
      readsPdfTexts = () => false,
    }: {
      readonly command: ReplicaCommand;
      readonly input: unknown;
      readonly id?: unknown;
      readonly readsPdfTexts?: (args: CliArguments) => boolean;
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
    const { promise: ended, resolve: end } = Promise.withResolvers<void>();
    try {
      const answered = await this.#answer(command, input, async (args) => {
        let texts: OpenPdfTexts | Extract<PdfTextsToRead, string> = "none";
        const source = await this.#admit(async (status) => {
          if (holdsNoCopy(status)) return status;
          if (readsPdfTexts(args)) texts = await this.#openTextsToRead(status);
          return this.#borrowSource();
        });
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
                pdfTexts: (library) =>
                  typeof texts === "string"
                    ? texts
                    : this.#holdTexts(texts, library, ended),
                budgetBytes: BUDGET_BYTES,
                stop,
                pluginVersion: BUILD.pluginVersion,
                cost,
              }),
            ),
          );
        } finally {
          this.#returnSource(source);
        }
      });
      if (besideSync || syncing()) cost.note({ beside: "sync" });
      else if (!alone || this.#readsStarted !== readsBefore)
        cost.note({ beside: "read" });
      return costed(answered);
    } finally {
      end();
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
