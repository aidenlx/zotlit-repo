import { delay as wait } from "@std/async";
import { Deferred, Effect, Exit, Redacted, Scope } from "effect";

import type { EffectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import type {
  ReadSample,
  SyncMeasure,
  SyncSample,
  SyncTrigger,
} from "@zotlit/web-library/fake-zotero-api/sync-measure";
import {
  isSyncEnd,
  measureSync,
} from "@zotlit/web-library/fake-zotero-api/sync-measure";
import { startWebWorker } from "@zotlit/zotero-reads/client/web-worker.ts";
import { WORKER_CLOSED } from "@zotlit/zotero-reads/contract/worker-signal.ts";

import { BENCH_KEY, BENCH_USER_ID } from "./account.ts";
import { benchmarkTime as now } from "./clock.ts";
import type {
  Cell,
  PerceivedStep,
  PaperProbe,
  WorkloadWitness,
} from "./perceived.ts";
import { perceivedStep } from "./perceived.ts";

export interface BenchInput {
  readonly account?: { readonly apiKey: string; readonly userID: number };
  readonly execute: EffectBridge["runPromise"];
  readonly signal?: AbortSignal;
  readonly source: string;
  readonly floor: string;
  readonly wasm: Uint8Array<ArrayBuffer>;
  readonly tokenizerVersion: number;
}

export interface StorageUse {
  readonly quota: number | null;
  readonly usage: number | null;
}

export interface PoolFile {
  readonly path: string;
  readonly bytes: number;
}

export interface SearchCheck {
  readonly sent: boolean;
  readonly endedAfterCommit: boolean | null;
  readonly foundChangedItem: boolean | null;
}

async function storageUse(): Promise<StorageUse> {
  const estimate = await navigator.storage?.estimate?.();
  return { quota: estimate?.quota ?? null, usage: estimate?.usage ?? null };
}

async function directoryAt(path: string, create: boolean) {
  let directory = await navigator.storage.getDirectory();
  for (const part of path.split("/").filter(Boolean))
    directory = await directory.getDirectoryHandle(part, { create });
  return directory;
}

export async function listOrigin(path = "/"): Promise<PoolFile[]> {
  const files: PoolFile[] = [];
  const walk = async (directory: FileSystemDirectoryHandle, prefix: string) => {
    for await (const entry of (
      directory as unknown as { values(): AsyncIterable<FileSystemHandle> }
    ).values()) {
      const at = `${prefix}/${entry.name}`;
      if (entry.kind === "directory") {
        files.push({ path: `${at}/`, bytes: 0 });
        await walk(entry as FileSystemDirectoryHandle, at);
      } else {
        let bytes = -1;
        try {
          bytes = (await (entry as FileSystemFileHandle).getFile()).size;
        } catch {
          bytes = -1;
        }
        files.push({ path: at, bytes });
      }
    }
  };
  try {
    await walk(await directoryAt(path, false), path === "/" ? "" : path);
  } catch (error) {
    if (!(error instanceof DOMException && error.name === "NotFoundError"))
      throw error;
  }
  return files;
}

export async function removeOriginPath(path: string): Promise<void> {
  const parts = path.split("/").filter(Boolean);
  const name = parts.pop();
  if (!name) return;
  try {
    const parent = await directoryAt(parts.join("/"), false);
    await parent.removeEntry(name, { recursive: true });
  } catch (error) {
    if (!(error instanceof DOMException && error.name === "NotFoundError"))
      throw error;
  }
}

type Client = Effect.Success<ReturnType<typeof startWebWorker>> & {
  readonly signal?: AbortSignal;
  readonly run: <A, E>(
    effect: Effect.Effect<A, E>,
    options?: { signal?: AbortSignal },
  ) => Promise<A>;
};

export async function startBenchWorker(
  input: BenchInput,
  config: { readonly apiUrl: string; readonly poolDirectory: string },
): Promise<{ readonly client: Client; readonly close: () => Promise<void> }> {
  const scope = Scope.makeUnsafe();
  const workers = new Map<Worker, Deferred.Deferred<void>>();
  const close = async () => {
    try {
      await input.execute(Scope.close(scope, Exit.void));
      await input.execute(
        Effect.forEach(workers.values(), (closed) => Deferred.await(closed), {
          concurrency: "unbounded",
          discard: true,
        }).pipe(Effect.timeoutOption("5 seconds")),
      );
    } finally {
      for (const worker of workers.keys()) worker.terminate();
      workers.clear();
    }
  };
  const run = <A, E>(
    effect: Effect.Effect<A, E>,
    { signal }: { signal?: AbortSignal } = {},
  ) =>
    input.execute(effect, {
      signal:
        signal && input.signal
          ? AbortSignal.any([input.signal, signal])
          : (signal ?? input.signal),
    });
  try {
    const client = await run(
      startWebWorker(
        {
          code: {
            source: new Blob([input.source], { type: "text/javascript" }),
            floor: new Blob([input.floor], { type: "text/javascript" }),
          },
          wasm: input.wasm.slice(),
          tokenizerVersion: input.tokenizerVersion,
        },
        {
          spawn(url) {
            const worker = new Worker(url, {
              name: "ZotLit replica benchmark",
            });
            const closed = Deferred.makeUnsafe<void>();
            worker.addEventListener("message", (event) => {
              if (event.data === WORKER_CLOSED)
                Deferred.doneUnsafe(closed, Exit.void);
            });
            worker.addEventListener("error", () =>
              Deferred.doneUnsafe(closed, Exit.void),
            );
            workers.set(worker, closed);
            return worker;
          },
          config: {
            source: "web-api",
            apiKey: Redacted.make(input.account?.apiKey ?? BENCH_KEY),
            baseUrl: config.apiUrl,
            poolDirectory: config.poolDirectory,
            consentedUserID: input.account?.userID ?? BENCH_USER_ID,
            logLevel: null,
          },
        },
      ).pipe(Scope.provide(scope)),
    );
    return {
      client: Object.assign(client, { signal: input.signal, run }),
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

interface Probe {
  readonly samples: SyncSample[];
  readonly reads: ReadSample[];
  readonly searches: { start: number; end: number; keys: string[] }[];
  stop(): Promise<void>;
}

function startProbe(
  client: Client,
  withReads: boolean,
  search: string | null,
): Probe {
  const samples: SyncSample[] = [];
  const reads: ReadSample[] = [];
  const searches: Probe["searches"] = [];
  const pending = new Set<Promise<unknown>>();
  let stopped = false;
  let searching = false;
  const searchDuringSync = () => {
    if (search === null || searching) return;
    searching = true;
    const start = now();
    const done = client
      .run(client.SearchItems({ libraryIDs: [1], query: search, limit: 10 }))
      .then((hits) => {
        searches.push({
          start,
          end: now(),
          keys: hits.map((hit) => hit.item.key),
        });
      })
      .catch(() => undefined)
      .finally(() => {
        searching = false;
        pending.delete(done);
      });
    pending.add(done);
  };
  const polling = (async () => {
    while (!stopped && !client.signal?.aborted) {
      const start = now();
      try {
        const status = await client.run(client.SyncStatus());
        samples.push({
          start,
          end: now(),
          ok: true,
          syncing: status.syncing,
          lastApply: status.lastApply ?? null,
        });
        if (status.syncing) searchDuringSync();
      } catch {
        samples.push({
          start,
          end: now(),
          ok: false,
          syncing: null,
          lastApply: null,
        });
      }
      await wait(5);
    }
  })();
  const read = () => {
    const start = now();
    const done = client
      .run(client.Libraries({}))
      .then(
        () => reads.push({ start, end: now(), ok: true }),
        () => reads.push({ start, end: now(), ok: false }),
      )
      .finally(() => pending.delete(done));
    pending.add(done);
  };
  const timerWindow = activeWindow;
  const cadence = withReads ? timerWindow.setInterval(read, 10) : undefined;
  return {
    samples,
    reads,
    searches,
    stop: async () => {
      stopped = true;
      timerWindow.clearInterval(cadence);
      await polling;
      await Promise.all(pending);
    },
  };
}

async function probedSync(
  client: Client,
  {
    withReads,
    outside,
    search = null,
  }: { withReads: boolean; outside: boolean; search?: string | null },
): Promise<{ measure: SyncMeasure; probe: Probe; trigger: SyncTrigger }> {
  const probe = startProbe(client, withReads, search);
  try {
    if (withReads)
      while (probe.reads.length < 10) {
        client.signal?.throwIfAborted();
        await wait(10);
      }
    let trigger: SyncTrigger;
    if (outside) trigger = { at: null, sequence: 0 };
    else {
      const status = await client.run(client.SyncStatus());
      trigger = { at: now(), sequence: status.lastApply?.sequence ?? 0 };
    }
    await client.run(client.Refresh());
    for (let tries = 0; ; tries++) {
      client.signal?.throwIfAborted();
      const last = probe.samples.findLast((sample) => sample.ok);
      if (last && isSyncEnd(last, trigger)) break;
      if (tries > 6_000)
        throw new Error(
          "No status answer showed the end of the sync within 60 s of Refresh",
        );
      await wait(10);
    }
    await probe.stop();
    return {
      measure: measureSync(probe.samples, probe.reads, trigger),
      probe,
      trigger,
    };
  } catch (error) {
    await probe.stop();
    throw error;
  }
}

export interface BenchCase {
  readonly name: string;
  readonly steps: readonly BenchStep[];
}

export type BenchStep =
  | { readonly kind: "reset"; readonly description?: string }
  | { readonly kind: "advance"; readonly description?: string }
  | {
      readonly kind: "sync";
      readonly label: string;
      readonly reads: boolean;
      readonly search?: string | null;
      readonly outside?: boolean;
    }
  | PerceivedStep;

export interface CaseControl {
  manifest(): Promise<{ readonly cases: readonly BenchCase[] }>;
  step(
    caseName: string,
    index: number,
  ): Promise<{
    readonly apiUrl?: string;
    readonly account?: BenchInput["account"];
    readonly target?: PaperProbe;
    readonly library?: unknown;
    readonly advanced?: unknown;
    readonly witness?: WorkloadWitness | null;
  }>;
  stats(): Promise<unknown>;
}

export interface SyncResult extends SyncMeasure {
  readonly label: string;
  readonly searchDuringApply: SearchCheck | null;
  readonly storageAfter: StorageUse;
}

export interface RunResult {
  readonly case: string;
  readonly run: number;
  readonly poolDirectory: string;
  readonly syncs: readonly SyncResult[];
  readonly cells: readonly Cell[];
  readonly details: Record<string, unknown>;
  readonly storage: {
    readonly before: StorageUse;
    readonly afterRun: StorageUse;
    readonly poolFiles: readonly PoolFile[];
    readonly poolBytes: number;
  };
  readonly finalStatus: unknown;
}

export interface BenchOptions {
  readonly runs: number;
  readonly cases?: readonly string[];
  readonly onProgress?: (line: string) => void;
  readonly onCells?: (sample: {
    caseName: string;
    run: number;
    cells: readonly Cell[];
    details: Readonly<Record<string, unknown>>;
  }) => void;
}

export async function runCase(
  start: (config: {
    apiUrl: string;
    poolDirectory: string;
    account: BenchInput["account"];
  }) => ReturnType<typeof startBenchWorker>,
  control: CaseControl,
  options: Pick<BenchOptions, "onCells"> & {
    benchCase: BenchCase;
    run: number;
    poolDirectory: string;
    log: (line: string) => void;
  },
): Promise<RunResult> {
  const { benchCase, run, poolDirectory, log, onCells } = options;
  await removeOriginPath(poolDirectory);
  const before = await storageUse();
  let worker: Awaited<ReturnType<typeof startBenchWorker>> | null = null;
  const syncs: SyncResult[] = [];
  const cells: Cell[] = [];
  const details: Record<string, unknown> = {};
  let apiUrl = "";
  let target: PaperProbe | undefined;
  let account: BenchInput["account"];
  let witness: WorkloadWitness | null = null;
  const openWorker = async () => {
    worker = await start({ account, apiUrl, poolDirectory });
    return worker;
  };
  try {
    for (const [index, step] of benchCase.steps.entries()) {
      if (step.kind === "reset" || step.kind === "advance") {
        log(
          `${benchCase.name} #${run}: ${step.kind} ${step.description ?? ""}`,
        );
        const answer = await control.step(benchCase.name, index);
        if (step.kind === "reset") {
          await worker?.close();
          await removeOriginPath(poolDirectory);
          apiUrl = answer.apiUrl ?? "";
          target = answer.target;
          if (answer.library) details.library = answer.library;
          account = answer.account;
          worker = await openWorker();
        }
        if (step.kind === "advance" && answer.target) target = answer.target;
        witness = answer.witness ?? null;
        if (answer.advanced) details.advanced = answer.advanced;
        continue;
      }
      if (!worker) throw new Error("The case syncs before a reset step");
      if (step.kind !== "sync") {
        worker = await perceivedStep(
          {
            storage: before,
            openWorker,
            ...(target && { target }),
            witness,
            control,
            poolDirectory,
            cells,
            details,
            log: (line) => log(`${benchCase.name} #${run}: ${line}`),
          },
          worker,
          step,
        );
        onCells?.({ caseName: benchCase.name, run, cells, details });
        continue;
      }
      log(`${benchCase.name} #${run}: sync ${step.label}`);
      const synced = await probedSync(worker.client, {
        withReads: step.reads,
        outside: step.outside ?? false,
        search: step.search ?? null,
      });
      const end = synced.probe.samples.find((sample) =>
        isSyncEnd(sample, synced.trigger),
      )!;
      const apply = end.lastApply!;
      const during = synced.probe.searches.find(
        (search) =>
          search.start >= apply.beganAt && search.start < apply.committedAt,
      );
      syncs.push({
        label: step.label,
        ...synced.measure,
        searchDuringApply:
          step.search == null
            ? null
            : {
                sent: during !== undefined,
                endedAfterCommit: during
                  ? during.end >= apply.committedAt
                  : null,
                foundChangedItem: during ? during.keys.length > 0 : null,
              },
        storageAfter: await storageUse(),
      });
      log(
        `${benchCase.name} #${run}: ${step.label} apply ${synced.measure.applyMs} ms, read wait ${synced.measure.readWaitMs} ms, status max ${synced.measure.statusAnswerMaxMs} ms`,
      );
    }
    const finalStatus = worker
      ? await worker.client.run(worker.client.SyncStatus())
      : null;
    await worker?.close();
    worker = null;
    const poolFiles = await listOrigin(poolDirectory);
    return {
      case: benchCase.name,
      run,
      poolDirectory,
      syncs,
      cells,
      details,
      storage: {
        before,
        afterRun: await storageUse(),
        poolFiles,
        poolBytes: poolFiles.reduce(
          (sum, file) => sum + Math.max(0, file.bytes),
          0,
        ),
      },
      finalStatus: finalStatus && {
        ...finalStatus,
        libraries: finalStatus.libraries.length,
      },
    };
  } finally {
    try {
      await worker?.close();
    } finally {
      await removeOriginPath(poolDirectory);
    }
  }
}

export async function runBench(
  input: BenchInput,
  control: CaseControl,
  options: BenchOptions,
): Promise<RunResult[]> {
  const log = options.onProgress ?? (() => undefined);
  const { cases } = await control.manifest();
  const chosen = options.cases
    ? cases.filter((c) => options.cases!.includes(c.name))
    : cases;
  if (chosen.length === 0)
    throw new Error("The manifest holds none of the cases asked for");
  const results: RunResult[] = [];
  const poolRoot = `/zotlit-development-replica-${crypto.randomUUID()}`;
  try {
    for (const benchCase of chosen)
      for (let index = 1; index <= options.runs; index++)
        results.push(
          await runCase(
            ({ account, ...config }) =>
              startBenchWorker(
                { ...input, account: account ?? input.account },
                config,
              ),
            control,
            {
              benchCase,
              run: index,
              poolDirectory: `${poolRoot}/${benchCase.name}-${index}`,
              log,
              onCells: options.onCells,
            },
          ),
        );
    return results;
  } finally {
    await removeOriginPath(poolRoot);
  }
}

const median = (values: readonly number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const at = (index: number) => sorted[index] ?? 0;
  return sorted.length % 2 ? at(mid) : (at(mid - 1) + at(mid)) / 2;
};

export function summarize(results: readonly RunResult[]) {
  const rows: Record<string, { median: number; max: number; all: number[] }> =
    {};
  const add = (key: string, value: number | null) => {
    if (value === null) return;
    (rows[key] ??= { median: 0, max: 0, all: [] }).all.push(value);
  };
  for (const result of results) {
    for (const sync of result.syncs) {
      const at = `${result.case} / ${sync.label}`;
      add(`${at} / applyMs`, sync.applyMs);
      add(`${at} / readWaitMs`, sync.readWaitMs);
      add(`${at} / statusAnswerMaxMs`, sync.statusAnswerMaxMs);
      add(`${at} / longestReadMs`, sync.longestReadMs);
      add(`${at} / syncMs`, sync.syncMs);
    }
    add(`${result.case} / poolBytes`, result.storage.poolBytes);
    for (const cell of result.cells)
      add(
        `${result.case} / ${cell.moment} / ${cell.label} / ${cell.metric} (${cell.unit})`,
        cell.value,
      );
  }
  for (const row of Object.values(rows)) {
    row.median = median(row.all);
    row.max = Math.max(...row.all);
  }
  return rows;
}
