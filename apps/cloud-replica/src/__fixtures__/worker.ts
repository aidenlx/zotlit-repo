import type { DurableObjectState } from "cloudflare:workers";
import { Duration, Effect, Scope } from "effect";
import { TestClock } from "effect/testing";

import type { ZoteroDatabase } from "@zotlit/db";
import { ItemQueryStatementObserver } from "@zotlit/db/item-query";
import { ItemQueryTuning } from "@zotlit/item-query";
import { loadSqliteWasm } from "@zotlit/sqlite/wasm";
import { sqliteWasmTrampolines } from "@zotlit/sqlite/trampolines";
import type { RowStore } from "@zotlit/page-store";
import { openPageStore } from "@zotlit/page-store";
import { durableObjectRowStore } from "@zotlit/page-store/durable-object";
import engineModule from "@zotlit/search-tokenizer/libraries/sqlite-engine.wasm";

import { searchStatement } from "#__fixtures__/search.ts";
import production from "#index.ts";
import type {
  CancelAnswer,
  CliArguments,
  CostedAnswer,
  ReplicaStatus,
  SyncRequest,
} from "#interface.ts";
import type { LifecycleEffect } from "#lifecycle.ts";
import {
  HELD_LIMIT_BYTES,
  INDEX_SLICE_ROWS,
  OUTPUT_GATE_TIMEOUT_MS,
  REQUEST_LIMIT_MS,
  SLICES,
  SPILL_BYTES,
} from "#limits.ts";
import { PDF_TEXT_FILE } from "#pdf-text-file.ts";
import type { ReplicaEnv } from "#replica.ts";
import { NO_HOOKS, Replica, STORE_STAMP } from "#replica.ts";
import type { SlicePlan } from "#slices.ts";

export type Call = "query" | "sync" | "erase";

export type CallRecord =
  | { readonly call: "query" | "sync"; readonly answer: unknown }
  | {
      readonly call: "erase";
      readonly copyRows: number;
      readonly status?: ReplicaStatus;
    }
  | { readonly call: Call; readonly error: string };

export type StopPoint = {
  readonly effect: LifecycleEffect<unknown>["type"] | "confirm";
  readonly when: "before" | "after" | "fails";
};

export interface LifecycleProbe {
  readonly status: ReplicaStatus;
  readonly alarmAt: number | null;
  readonly alarmRuns: number;
  readonly alarms: number;
  readonly answersWithSourceOpen: readonly ("erase" | "alarm")[];
}

export interface Stretches {
  readonly rows: readonly number[];
  readonly waitsWithNoWrite: number;
}

export interface StorageWork {
  readonly stagedInCommit: number;
  readonly writesOutside: number;
  readonly readsInside: number;
}

export interface QueryStatements {
  readonly run: number;
  readonly atCancel: number | null;
}

export interface StoredPdfTexts {
  readonly holders: readonly { readonly key: string; readonly md5: string }[];
  readonly texts: readonly { readonly md5: string; readonly bytes: number }[];
  readonly files: readonly {
    readonly itemID: number;
    readonly key: string;
    readonly md5: string;
    readonly keyInLibrary?: unknown;
  }[];
  readonly freePages: number;
}

export interface TextHits {
  readonly storageRows: number;
  readonly copyRows: number;
  readonly tables: readonly string[];
}

let incarnations = 0;
const otherBuilds = new Set<string>();
const requestLimits = new Map<string, number>();
const spillBytesOf = new Map<string, number>();
const storeReadFailures = new Map<string, number>();

const decoder = new TextDecoder("utf-8", { fatal: false });

const messageOf = (error: unknown) =>
  Error.isError(error) ? error.message : String(error);

function bounded<T>(answer: Promise<T>, limitMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    answer,
    new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error(`no answer in ${limitMs} ms`)),
        limitMs,
      );
    }),
  ]).finally(() => clearTimeout(timer));
}

const asText = (value: unknown): string =>
  value instanceof ArrayBuffer || ArrayBuffer.isView(value)
    ? decoder.decode(value)
    : String(value);

function fullStack(): string {
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = Infinity;
  try {
    return new Error().stack ?? "";
  } finally {
    Error.stackTraceLimit = limit;
  }
}

const inCommit = () => /\bChunkStore\d*\.commit\b/u.test(fullStack());
const inPreparation = () =>
  /\bChunkStore\d*\.stageNextStep\b/u.test(fullStack());

export class TestReplica extends Replica {
  readonly #stores: RowStore[] = [];
  #failStagedWrites = false;
  #commitReadsBeforeFailure: number | undefined;
  #heldLimitBytes = HELD_LIMIT_BYTES;
  readonly #incarnation = ++incarnations;
  #alarmRuns = 0;
  #alarms = 0;
  #ranSyncSlice = false;
  readonly #alarmRows: number[] = [];
  #slices: SlicePlan = SLICES;
  #indexSliceRows = INDEX_SLICE_ROWS;
  #refuseStops = false;
  #refusedStops = 0;
  #heldAlarms: PromiseWithResolvers<void> | undefined;
  #alarmArrived = Promise.withResolvers<void>();
  readonly #answersWithSourceOpen: ("erase" | "alarm")[] = [];
  #stop: StopPoint | undefined;
  #heldReads: PromiseWithResolvers<void> | undefined;
  #readsHeld = 0;
  #rowsOfEachRead = 0;
  #readArrived = Promise.withResolvers<void>();
  #storeReadFailures: number;
  readonly #storageWork = {
    depth: 0,
    writesOutside: 0,
    readsInside: 0,
    stagedInCommit: 0,
  };
  #confirmLimitMs = OUTPUT_GATE_TIMEOUT_MS;
  #heldConfirms: PromiseWithResolvers<void> | undefined;
  #confirmArrived = Promise.withResolvers<void>();
  #stretchFrom: number | undefined;
  readonly #stretches: number[] = [];
  #waitsWithNoWrite = 0;
  #stopInPurge = false;
  #preparationSteps = 0;
  readonly #moveCalls = { marks: 0, moves: 0 };
  #stopAtMoveCall: number | undefined;
  #simulateTime = false;
  #syncClock: TestClock.TestClock | undefined;
  #stoppedClock: number | undefined;
  #statements = 0;
  #statementsAtCancel: number | null = null;
  #atStatement: (() => void) | undefined;
  #readChunk: number | null = null;

  constructor(ctx: DurableObjectState, env: ReplicaEnv) {
    super(ctx, env, {
      stamp: otherBuilds.has(ctx.id.toString()) ? STORE_STAMP + 1 : STORE_STAMP,
      requestLimitMs: requestLimits.get(ctx.id.toString()) ?? REQUEST_LIMIT_MS,
      read: (answer) => {
        const chunk = this.#readChunk;
        return answer.pipe(
          Effect.provideService(ItemQueryStatementObserver, () => {
            this.#statements++;
            this.#atStatement?.();
          }),
          chunk === null
            ? (read) => read
            : Effect.updateService(ItemQueryTuning, (tuning) => ({
                ...tuning,
                scanPageSize: chunk,
                hydrateChunkSize: chunk,
              })),
        );
      },
      beforeRead: () => {
        this.#readRows(this.#rowsOfEachRead);
        if (this.#heldReads === undefined) return Promise.resolve();
        this.#readsHeld++;
        this.#readArrived.resolve();
        this.#readArrived = Promise.withResolvers();
        return this.#heldReads.promise;
      },
      rowStore: (store) => {
        this.#stores.push(store);
        const work = this.#storageWork;
        const write =
          <A extends unknown[]>(method: (...args: A) => void) =>
          (...args: A) => {
            if (work.depth === 0) work.writesOutside++;
            this.#stretchFrom ??= this.#rowsDone();
            method(...args);
          };
        return {
          ...store,
          writeSettings: write((settings) => store.writeSettings(settings)),
          transaction: (body) => {
            work.depth++;
            try {
              return store.transaction(body);
            } finally {
              work.depth--;
            }
          },
          writeFile: write((file, facts) => store.writeFile(file, facts)),
          deleteFile: write((file) => store.deleteFile(file)),
          deleteChunks: write((file, from) => store.deleteChunks(file, from)),
          deleteStaged: write((file) => store.deleteStaged(file)),
          readStaged: (file, segment, range) => {
            if (work.depth > 0 && range !== undefined) work.readsInside++;
            return store.readStaged(file, segment, range);
          },
          writeChunk: (file, chunk) => {
            if (work.depth === 0) work.writesOutside++;
            this.#stretchFrom ??= this.#rowsDone();
            store.writeChunk(file, chunk);
          },
          writeMove: write((file, move) => {
            this.#countMoveCall("marks");
            store.writeMove(file, move);
          }),
          deleteSegment: write((file, segment) => {
            if (this.#moveCalls.marks > 0) this.#countMoveCall("moves");
            store.deleteSegment(file, segment);
          }),
          writeStaged: (file, staged) => {
            if (this.#failStagedWrites)
              throw new Error("SQLITE_IOERR: the test refuses this staged write");
            if (inCommit()) work.stagedInCommit++;
            if (inPreparation()) this.#preparationSteps++;
            if (work.depth === 0) work.writesOutside++;
            this.#stretchFrom ??= this.#rowsDone();
            store.writeStaged(file, staged);
          },
          readChunks: (file, from, to) => {
            if (work.depth > 0) work.readsInside++;
            if (
              this.#storeReadFailures > 0 &&
              !inCommit()
            ) {
              this.#storeReadFailures--;
              throw new Error("SQLITE_IOERR: the test refuses a read of the store");
            }
            if (
              this.#commitReadsBeforeFailure !== undefined &&
              inCommit() &&
              this.#commitReadsBeforeFailure-- === 0
            ) {
              this.#commitReadsBeforeFailure = undefined;
              throw new Error("SQLITE_IOERR: the test refuses a read of a commit");
            }
            return store.readChunks(file, from, to);
          },
        };
      },
      heldLimitBytes: () => this.#heldLimitBytes,
      slices: () => this.#slices,
      indexSliceRows: () => this.#indexSliceRows,
      syncClock: (scope) => {
        if (!this.#simulateTime) return undefined;
        const clock = Effect.runSync(Scope.provide(TestClock.make(), scope));
        this.#syncClock = clock;
        return {
          clock,
          now: () => clock.currentTimeMillisUnsafe(),
          after: (ms, run) =>
            Effect.runCallback(Effect.map(clock.sleep(Duration.millis(ms)), run)),
        };
      },
      stopSync: (stop) => {
        if (!this.#refuseStops) return stop();
        this.#refusedStops++;
        return Promise.resolve(false);
      },
      spillBytes: () => spillBytesOf.get(ctx.id.toString()) ?? SPILL_BYTES,
      confirm: async (confirm) => {
        if (this.#stretchFrom === undefined) this.#waitsWithNoWrite++;
        this.#endStretch();
        if (this.#heldConfirms !== undefined) {
          this.#confirmArrived.resolve();
          await this.#heldConfirms.promise;
        }
        const stop =
          this.#stop?.effect === "confirm" ? this.#stop : undefined;
        if (stop !== undefined) this.#stop = undefined;
        if (stop?.when === "before")
          this.ctx.abort("The test stops the object before a confirm");
        await confirm();
        if (stop?.when === "after")
          this.ctx.abort("The test stops the object after a confirm");
      },
      confirmLimitMs: () => this.#confirmLimitMs,
      betweenPurgeSteps: async () => {
        if (!this.#stopInPurge) return;
        await this.ctx.storage.sync();
        this.ctx.abort("The test stops the object between the two steps of a purge");
      },
      clock: () => this.#stoppedClock ?? NO_HOOKS.clock(),
      perform: async (effect, perform) => {
        if (effect.type === "start-sync" || effect.type === "open-slice")
          this.#ranSyncSlice = true;
        if (effect.type === "match-pdf-texts" && this.#ranSyncSlice) {
          this.#ranSyncSlice = false;
          if (Replica.sourceOpen(this)) this.#answersWithSourceOpen.push("alarm");
        }
        const stop =
          this.#stop?.effect === effect.type ? this.#stop : undefined;
        if (stop !== undefined) this.#stop = undefined;
        if (stop?.when === "before")
          this.ctx.abort(`The test stops the object before ${effect.type}`);
        if (stop?.when === "fails")
          throw new Error(`The test refuses the step ${effect.type}`);
        await perform();
        if (stop?.when === "after")
          this.ctx.abort(`The test stops the object after ${effect.type}`);
      },
    });
    this.#storeReadFailures = storeReadFailures.get(ctx.id.toString()) ?? 0;
    storeReadFailures.delete(ctx.id.toString());
  }

  #readRows(count: number): void {
    const store = this.#stores.at(-1)!;
    const end = store.rows.read + count;
    while (store.rows.read < end) store.readChunks(PDF_TEXT_FILE, 0, count);
  }

  #countMoveCall(call: "marks" | "moves"): void {
    this.#moveCalls[call]++;
    const { marks, moves } = this.#moveCalls;
    if (marks + moves === this.#stopAtMoveCall)
      this.ctx.abort(`The test stops the object after ${marks} marks and ${moves} moves`);
  }

  #rowsDone(): number {
    const { read, written } = this.rowCounts();
    return read + written;
  }

  #endStretch(): void {
    if (this.#stretchFrom !== undefined)
      this.#stretches.push(this.#rowsDone() - this.#stretchFrom);
    this.#stretchFrom = undefined;
  }

  simulateSyncTime(): void {
    this.#simulateTime = true;
  }

  syncDeadlines(): number[] {
    return this.#syncClock?.stateUnsafe().sleeps.map(([at]) => at) ?? [];
  }

  advanceSyncTime(ms: number): Promise<void> {
    return Effect.runPromise(this.#syncClock!.adjust(ms));
  }

  stopClock(at: number): void {
    this.#stoppedClock = at;
  }

  override async cancel(id: unknown): Promise<CancelAnswer> {
    this.#statementsAtCancel = this.#statements;
    return super.cancel(id);
  }

  async queryAndEndPdfTextsInIt(args: CliArguments): Promise<CostedAnswer> {
    const { promise, resolve } = Promise.withResolvers<void>();
    this.#atStatement = () => {
      this.#atStatement = undefined;
      resolve(this.endPdfTexts());
    };
    const answer = await this.query(args);
    await promise;
    return answer;
  }

  readInChunksOf(items: number | null): void {
    this.#readChunk = items;
  }

  queryStatements(): QueryStatements {
    return { run: this.#statements, atCancel: this.#statementsAtCancel };
  }

  confirmWithin(limitMs: number): void {
    this.#confirmLimitMs = limitMs;
  }

  takeStretches(): Stretches {
    this.#endStretch();
    const waitsWithNoWrite = this.#waitsWithNoWrite;
    this.#waitsWithNoWrite = 0;
    return { rows: this.#stretches.splice(0), waitsWithNoWrite };
  }

  holdConfirms(): void {
    this.#heldConfirms = Promise.withResolvers();
    this.#confirmArrived = Promise.withResolvers();
  }

  async confirmHeld(): Promise<void> {
    await this.#confirmArrived.promise;
  }

  passConfirm(): void {
    const passed = this.#heldConfirms;
    this.holdConfirms();
    passed?.resolve();
  }

  releaseConfirms(): void {
    this.#heldConfirms?.resolve();
    this.#heldConfirms = undefined;
  }

  storageWork(): StorageWork {
    const { writesOutside, readsInside, stagedInCommit } = this.#storageWork;
    this.#storageWork.writesOutside = 0;
    this.#storageWork.readsInside = 0;
    this.#storageWork.stagedInCommit = 0;
    return { writesOutside, readsInside, stagedInCommit };
  }

  preparationSteps(): number {
    return this.#preparationSteps;
  }

  moveCalls(): { readonly marks: number; readonly moves: number } {
    return this.#moveCalls;
  }

  stopAtMoveCall(call: number): void {
    this.#stopAtMoveCall = call;
  }

  movesLeft(): { readonly moves: number; readonly staged: number } {
    const count = (table: string) =>
      Number(this.ctx.storage.sql.exec(`select count(*) as rows from ${table}`).toArray()[0]!.rows);
    return { moves: count("page_store_moves"), staged: count("page_store_segments") };
  }

  incarnation(): number {
    return this.#incarnation;
  }

  failStagedWrites(): void {
    this.#failStagedWrites = true;
  }

  spillAbove(bytes: number): void {
    spillBytesOf.set(this.ctx.id.toString(), bytes);
  }

  sliceAt(plan: SlicePlan): void {
    this.#slices = plan;
  }

  /** As the searches of a library that is larger than the page cache. */
  readRowsInEachSearch(rows: number): void {
    this.#rowsOfEachRead = rows;
  }

  indexSlicesOf(rows: number): void {
    this.#indexSliceRows = rows;
  }

  refuseStops(): void {
    this.#refuseStops = true;
  }

  refusedStops(): number {
    return this.#refusedStops;
  }

  writeEachCommit(): void {
    this.#heldLimitBytes = 0;
  }

  failCommitRead(readsBefore = 0): void {
    this.#commitReadsBeforeFailure = readsBefore;
  }

  refuseStoreTables(): void {
    this.ctx.storage.sql.exec("drop table page_store_segments");
    this.ctx.storage.sql.exec(
      "create index page_store_segments on page_store_numbered_files (size)",
    );
  }

  allowStoreTables(): void {
    this.ctx.storage.sql.exec("drop index page_store_segments");
  }

  override async alarm(): Promise<void> {
    this.#alarms++;
    this.#alarmRuns++;
    this.#ranSyncSlice = false;
    try {
      if (this.#heldAlarms !== undefined) {
        this.#alarmArrived.resolve();
        await this.#heldAlarms.promise;
      }
      const before = this.rowCounts();
      await super.alarm();
      const after = this.rowCounts();
      this.#alarmRows.push(
        after.read + after.written - before.read - before.written,
      );
    } finally {
      this.#alarmRuns--;
    }
    if (this.#ranSyncSlice && Replica.sourceOpen(this) && (await this.status()).state !== "syncing")
      this.#answersWithSourceOpen.push("alarm");
  }

  runAlarm(): Promise<void> {
    return this.alarm();
  }

  alarmRows(): number[] {
    return [...this.#alarmRows];
  }

  holdAlarms(): void {
    this.#heldAlarms = Promise.withResolvers();
    this.#alarmArrived = Promise.withResolvers();
  }

  async alarmHeld(): Promise<void> {
    await this.#alarmArrived.promise;
  }

  passAlarm(): void {
    const passed = this.#heldAlarms;
    this.holdAlarms();
    passed?.resolve();
  }

  releaseAlarms(): void {
    this.#heldAlarms?.resolve();
    this.#heldAlarms = undefined;
  }

  progressMethods(): string[] {
    return Object.getOwnPropertyNames(Replica.prototype).filter(
      (name) =>
        ![
          "constructor",
          "alarm",
          "erase",
          "source",
          "guide",
          "cancel",
          "startPdfTexts",
          "endPdfTexts",
        ].includes(name),
    );
  }

  storedAlarm(): Promise<number | null> {
    return this.ctx.storage.getAlarm();
  }

  loseAlarm(): Promise<void> {
    return this.ctx.storage.deleteAlarm();
  }

  override async erase(): Promise<void> {
    await super.erase();
    if (Replica.sourceOpen(this)) this.#answersWithSourceOpen.push("erase");
  }

  stopAt(stop: StopPoint): void {
    this.#stop = stop;
  }

  restart(): never {
    return this.ctx.abort("The test starts the object again");
  }

  holdReadsAfterCheck(): void {
    this.#heldReads = Promise.withResolvers();
    this.#readsHeld = 0;
  }

  async readHeld(count = 1): Promise<void> {
    while (this.#readsHeld < count) await this.#readArrived.promise;
  }

  releaseReads(): void {
    this.#heldReads?.resolve();
    this.#heldReads = undefined;
  }

  restartWithRequestLimit(limitMs: number): never {
    requestLimits.set(this.ctx.id.toString(), limitMs);
    return this.ctx.abort("The test starts the object with another request limit");
  }

  restartWithStoreReadFailures(reads: number): never {
    storeReadFailures.set(this.ctx.id.toString(), reads);
    return this.ctx.abort("The test starts the object with failing reads of the store");
  }

  restartAsBuild(): never {
    otherBuilds.add(this.ctx.id.toString());
    return this.ctx.abort("The test starts the object as a build with another replica stamp");
  }

  async loseCopy(): Promise<never> {
    const sql = this.ctx.storage.sql;
    for (const { name } of sql
      .exec("select name from sqlite_master where type = 'table' and name not like '_cf_%' and name not like 'sqlite_%' and name != 'replica_state'")
      .toArray())
      sql.exec(`delete from "${String(name)}"`);
    await this.ctx.storage.sync();
    return this.ctx.abort("The test removed the store of the copy");
  }

  async lifecycleProbe(): Promise<LifecycleProbe> {
    const alarmAt = await this.ctx.storage.getAlarm();
    const alarmRuns = this.#alarmRuns;
    return {
      status: await this.status(),
      alarmAt,
      alarmRuns,
      alarms: this.#alarms,
      answersWithSourceOpen: [...this.#answersWithSourceOpen],
    };
  }

  inOneTurn({
    calls,
    request,
    query,
    limitMs,
  }: {
    readonly calls: readonly Call[];
    readonly request: SyncRequest;
    readonly query: CliArguments;
    readonly limitMs: number;
  }): Promise<CallRecord[]> {
    return Promise.all(
      calls.map((call) =>
        bounded<unknown>(
          call === "query"
            ? this.query(query).then(({ answer }) => answer)
            : call === "sync"
              ? this.sync(request)
              : this.erase(),
          limitMs,
        ).then(
          async (answer): Promise<CallRecord> => {
            if (call !== "erase") return { call, answer };
            const copyRows = this.copyRows();
            return { call, copyRows, status: await this.status() };
          },
          (error: unknown): CallRecord => ({ call, error: messageOf(error) }),
        ),
      ),
    );
  }

  rowCounts(): { read: number; written: number } {
    return this.#stores.reduce(
      (total, { rows }) => ({
        read: total.read + rows.read,
        written: total.written + rows.written,
      }),
      { read: 0, written: 0 },
    );
  }

  *#storage(): Generator<{ readonly table: string; readonly values: readonly unknown[] }> {
    const sql = this.ctx.storage.sql;
    for (const { name } of sql
      .exec("select name from sqlite_master where type = 'table' and name not like '_cf_%' and name not like 'sqlite_%'")
      .toArray())
      for (const row of sql.exec(`select * from "${String(name)}"`).toArray())
        yield { table: String(name), values: Object.values(row) };
    for (const entry of this.ctx.storage.kv.list())
      yield { table: "_cf_KV", values: [...entry, JSON.stringify(entry[1])] };
  }

  storedRows(): number {
    return this.#storage().reduce((total) => total + 1, 0);
  }

  copyRows(): number {
    return this.#storage().reduce(
      (total, { table }) => (table === "replica_state" ? total : total + 1),
      0,
    );
  }

  async findText(text: string): Promise<TextHits> {
    const tables: string[] = [];
    let storageRows = 0;
    for (const { table, values } of this.#storage())
      if (values.some((value) => asText(value).includes(text))) {
        storageRows++;
        tables.push(`storage:${table}`);
      }
    let copyRows = 0;
    await this.#openStoredCopy((file, db) => {
      const names = db.all<{ name: string }>(
        "select name from sqlite_master where type = 'table'",
      );
      for (const { name } of names)
        for (const row of db.all<Record<string, unknown>>(`select * from "${name}"`))
          if (Object.values(row).some((value) => asText(value).includes(text))) {
            copyRows++;
            tables.push(`${file}:${name}`);
          }
    });
    return { storageRows, copyRows, tables: [...new Set(tables)] };
  }

  async search(match: string): Promise<string[]> {
    const keys: string[] = [];
    await this.#openStoredCopy((_file, db) => {
      if (db.all("select 1 from sqlite_master where name = 'itemIndex'").length === 0) return;
      keys.push(...db.all<{ key: string }>(searchStatement(match)).map(({ key }) => key));
    });
    return keys;
  }

  async changeStoredCopy(change: string): Promise<void> {
    await this.#openStoredCopy((file, db) => {
      if (file !== PDF_TEXT_FILE) db.run(change);
    });
  }

  async alarmsEnded(): Promise<void> {
    while (this.#alarmRuns > 0 || (await this.storedAlarm()) !== null)
      await new Promise((resolve) => setTimeout(resolve, 10));
  }

  async changePdfTexts(change: string): Promise<void> {
    await this.alarmsEnded();
    await this.#openStoredCopy((file, db) => {
      if (file === PDF_TEXT_FILE) db.run(change);
    });
  }

  stopInPurge(): void {
    this.#stopInPurge = true;
  }

  async storedPdfTexts(): Promise<StoredPdfTexts | null> {
    const keys = new Map<unknown, unknown>();
    const texts: StoredPdfTexts[] = [];
    await this.#openStoredCopy((file, db) => {
      if (file !== PDF_TEXT_FILE)
        for (const { itemID, key } of db.all<Record<string, unknown>>("select itemID, key from items"))
          keys.set(itemID, key);
      else
        texts.push({
          holders: db.all("select key, md5 from cloudPdfHolder order by key"),
          texts: db.all("select md5, (select sum(length(data)) from pdfTextPart as p where p.textID = t.textID) as bytes from pdfText as t order by md5"),
          files: db.all("select itemID, key, md5 from pdfFile join pdfText using (textID) order by key"),
          freePages: db.all<{ pages: number }>("select freelist_count as pages from pragma_freelist_count")[0]!.pages,
        });
    });
    return (
      texts.map((stored) => ({
        ...stored,
        files: stored.files.map((file) => ({ ...file, keyInLibrary: keys.get(file.itemID) })),
      }))[0] ?? null
    );
  }

  pdfTextStorage(): { readonly rows: number; readonly choice: number; readonly databaseSize: number } {
    const sql = this.ctx.storage.sql;
    const count = (from: string) =>
      Number(sql.exec(`select count(*) as rows from ${from}`).toArray()[0]!.rows);
    return {
      rows:
        count("page_store_numbered_files where file like '%pdf-text%'") +
        count("page_store_wiped_chunks where id >= 0") +
        count("page_store_wiped_staged where id >= 0"),
      choice: count("pdf_text_state"),
      databaseSize: sql.databaseSize,
    };
  }

  /** Miniflare names the file of an object by its ID. */
  fileName(): string {
    return this.ctx.id.toString();
  }

  pdfTextChunks(): string[] {
    return ["page_store_wiped_chunks", "page_store_wiped_staged"].flatMap((table) =>
      this.ctx.storage.sql
        .exec(`select data from ${table} where id >= 0`)
        .toArray()
        .map(({ data }) => Buffer.from(data as ArrayBuffer).toString("base64")),
    );
  }

  async itemIndexMeta(): Promise<Record<string, unknown>[]> {
    const rows: Record<string, unknown>[] = [];
    await this.#openStoredCopy((_file, db) => {
      rows.push(...db.all<Record<string, unknown>>("select key, value from itemIndexMeta order by key"));
    });
    return rows;
  }

  async #openStoredCopy(read: (file: string, db: ZoteroDatabase) => void): Promise<void> {
    const files = this.ctx.storage.sql
      .exec("select file from page_store_numbered_files")
      .toArray()
      .map(({ file }) => String(file))
      .filter((file) => !/-(?:journal|wal|shm)$/u.test(file));
    const pages = openPageStore(durableObjectRowStore(this.ctx.storage, { wipedFile: PDF_TEXT_FILE }));
    const engine = await loadSqliteWasm({
      wasm: engineModule,
      storage: "custom",
      install: pages.install,
      trampolines: sqliteWasmTrampolines,
    });
    try {
      for (const file of files) {
        const database = engine.open({ file });
        try {
          read(file, database.db);
        } finally {
          database.close();
        }
      }
    } finally {
      engine.close();
    }
  }
}

interface Env {
  readonly REPLICA: {
    idFromName(name: string): unknown;
    get(id: unknown): Record<string, (...args: unknown[]) => Promise<unknown>>;
  };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/production") return production.fetch();
    const { object, method, args } = JSON.parse(await request.text(), (_key, value: unknown) =>
      typeof value === "object" && value !== null && "base64" in value
        ? Buffer.from(String(value.base64), "base64")
        : value,
    ) as {
      object: string;
      method: string;
      args: unknown[];
    };
    const stub = env.REPLICA.get(env.REPLICA.idFromName(object));
    try {
      return Response.json({ value: (await stub[method]!(...args)) ?? null });
    } catch (error) {
      return Response.json({
        error: Error.isError(error) ? error.message : String(error),
      });
    }
  },
};
