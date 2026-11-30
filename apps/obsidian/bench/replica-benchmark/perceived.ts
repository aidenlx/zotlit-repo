import { delay as wait } from "@std/async";
import { Stream } from "effect";

import { QUERY_COMMAND } from "@zotlit/query-views/worker/item-query/contract.ts";
import type { QueryJob } from "@zotlit/query-views/worker/item-query/worker-protocol.ts";
import { MY_LIBRARY_SCOPE } from "@zotlit/zotero-reads/contract/library-scope.ts";
import type { DecodedQuery } from "@zotlit/zotero-reads/contract/query-codec.ts";
import { formatIndexedKey } from "@zotlit/zotero-types/keys";

import type {
  CaseControl,
  PoolFile,
  StorageUse,
  startBenchWorker,
} from "./bench.ts";
import { listOrigin } from "./bench.ts";
import { benchmarkTime as now } from "./clock.ts";
import { prepareEditorInput } from "./editor-input.ts";

export interface Cell {
  readonly moment: string;
  readonly label: string;
  readonly metric: string;
  readonly value: number | null;
  readonly unit: "ms" | "bytes" | "count";
  readonly note?: string;
}

export type PerceivedStep =
  | { readonly kind: "first-answers"; readonly label: string }
  | { readonly kind: "restart"; readonly label: string }
  | { readonly kind: "unchanged-sync"; readonly label: string }
  | {
      readonly kind: "freshness";
      readonly label: string;
      readonly round: number;
    }
  | {
      readonly kind: "interact";
      readonly label: string;
      readonly durationMs?: number;
      readonly sync?: boolean;
      readonly round?: number;
      readonly ops?: readonly string[];
    }
  | { readonly kind: "stop"; readonly label: string }
  | { readonly kind: "remove"; readonly label: string }
  | { readonly kind: "storage"; readonly label: string };

type Worker = Awaited<ReturnType<typeof startBenchWorker>>;
type Client = Worker["client"];

export interface PerceivedContext {
  readonly witness?: WorkloadWitness | null;
  readonly target?: PaperProbe;
  readonly storage: StorageUse;
  readonly openWorker: () => Promise<Worker>;
  readonly control: CaseControl;
  readonly poolDirectory: string;
  readonly cells: Cell[];
  readonly details: Record<string, unknown>;
  readonly log: (line: string) => void;
}

const round = (value: number) => Math.round(value);

export interface WorkloadWitness {
  readonly library: { type: "user" | "group"; id: number };
  readonly key: string;
  readonly kind: "annotation" | "paper";
  readonly title?: string;
  readonly color?: string;
  readonly comment?: string;
  readonly parentKey?: string;
  readonly deleted: boolean;
}

async function currentWitness(client: Client, witness: WorkloadWitness) {
  const libraries = await client.run(client.Libraries({}));
  const local = libraries.find(
    (lib) =>
      lib.type === witness.library.type &&
      (lib.type === "user" || lib.groupID === witness.library.id),
  );
  if (!local) return { ok: false, observed: "library unavailable" };
  if (witness.kind === "annotation") {
    const { annotations } = await client.run(
      client.AnnotationSources({
        libraryID: local.libraryID,
        keys: [witness.key],
      }),
    );
    const annotation = annotations.find((a) => a.key === witness.key);
    return {
      ok: witness.deleted
        ? !annotation
        : !!annotation &&
          annotation.color === witness.color &&
          (annotation.comment ?? "") === (witness.comment ?? "") &&
          annotation.parentKey === witness.parentKey,
      observed: annotation?.key ?? null,
    };
  }
  const indexedKey = formatIndexedKey(witness.key, local.groupID);
  const items = await client.run(
    client.ItemsByIndexedKeys({ indexedKeys: [indexedKey] }),
  );
  const item = items.get(indexedKey);
  const title = item && "title" in item.fields ? item.fields.title : null;
  return {
    ok: witness.deleted
      ? !item
      : item?.libraryID === local.libraryID && title === witness.title,
    observed: item ? { key: item.key, title } : null,
  };
}

export interface PaperProbe {
  readonly title: string;
  readonly key: string;
  readonly citekey: string | null;
  readonly queryText: string;
}

const UNIFORM_PAPER: PaperProbe = {
  title: "Seeded study 1 of reading habits",
  key: "I2222222",
  citekey: "seed1",
  queryText: "Seeded study 1 of",
};

const queryJob = (id: string, text: string) => {
  const query: DecodedQuery = {
    from: "items",
    libraries: null,
    filter: `title.contains(${JSON.stringify(text)})`,
    fields: ["title"],
    limit: 20,
  };
  return {
    schema: false,
    dataset: query.from,
    command: QUERY_COMMAND,
    query,
    id,
    vault: { name: "Bench", path: "/vaults/bench" },
    scope: MY_LIBRARY_SCOPE,
    attachmentPaths: { dataDir: "/zotero", baseAttachmentPath: null },
  } satisfies QueryJob;
};

let queryCount = 0;

interface Probe {
  readonly name: "search" | "citation" | "query";
  readonly send: (
    client: Client,
    text?: string,
  ) => Promise<{ ok: boolean; title?: string | null }>;
}

const search = (
  client: Client,
  paper: PaperProbe,
  {
    text = paper.title,
    signal,
    limit = 10,
  }: { text?: string; signal?: AbortSignal; limit?: number } = {},
) =>
  client
    .run(client.SearchItems({ libraryIDs: [1], query: text, limit }), {
      signal,
    })
    .then((hits) => {
      const hit = hits.find((found) => found.item.key === paper.key);
      return {
        ok: hits.length > 0,
        title: hit
          ? ((hit.item.fields as { title?: string }).title ?? null)
          : null,
        found: hit !== undefined,
      };
    });

const editorResultLimit = 50;

const preparePaperInput = (client: Client, paper: PaperProbe) =>
  prepareEditorInput(paper.title, (text, signal) =>
    search(client, paper, { text, signal, limit: editorResultLimit }).then(
      (answer) => answer.found && answer.title === paper.title,
    ),
  );

const probesFor = (paper: PaperProbe): readonly Probe[] => [
  {
    name: "search",
    send: (client) =>
      search(client, paper, {
        text: paper === UNIFORM_PAPER ? paper.title : paper.key,
      }).then((answer) => ({
        ok: answer.found,
        title: answer.title,
      })),
  },
  {
    name: "citation",
    send: (client) =>
      client
        .run(
          client.CitationLookup(
            paper.citekey
              ? { scope: null, citekeys: [paper.citekey] }
              : { scope: null, indexedKeys: [paper.key] },
          ),
        )
        .then((answer) => ({
          ok: paper.citekey
            ? answer.citekeys.get(paper.citekey)?.kind === "unique"
            : answer.indexedKeys.get(paper.key) === null,
        })),
  },
  {
    name: "query",
    send: (client) =>
      client
        .run(
          Stream.runCollect(
            client.QueryAnswer({
              job: queryJob(`bench-${++queryCount}`, paper.queryText),
            }),
          ),
        )
        .then((parts) => {
          const head = parts.find((part) => part._tag === "Head");
          return {
            ok:
              head?.summary.ok === true &&
              Number(head.summary.returnedCount) > 0,
          };
        }),
  },
];

async function firstAnswers(client: Client, from: number, paper: PaperProbe) {
  const out: Record<
    string,
    {
      firstMs: number | null;
      attempts: number;
      failures: number;
      lastError: string | null;
    }
  > = {};
  await Promise.all(
    probesFor(paper).map(async (probe) => {
      const record = {
        firstMs: null as number | null,
        attempts: 0,
        failures: 0,
        lastError: null as string | null,
      };
      out[probe.name] = record;
      while (now() - from < 300_000) {
        client.signal?.throwIfAborted();
        record.attempts++;
        try {
          const answer = await probe.send(client);
          if (answer.ok) {
            record.firstMs = round(now() - from);
            return;
          }
        } catch (error) {
          record.failures++;
          record.lastError = String(
            (error as { _tag?: string })?._tag ?? error,
          );
        }
        await wait(100);
      }
    }),
  );
  return out;
}

interface StatusTrace {
  readonly samples: {
    at: number;
    ms: number;
    syncing: boolean;
    phase: string | null;
    state: string;
    lastApply: unknown;
  }[];
  stop(): Promise<void>;
}

async function settleMeasuredPair<A, B>(
  primary: Promise<A>,
  companion: Promise<B> | B,
  trace: StatusTrace,
) {
  const tasks = [primary, Promise.resolve(companion)] as const;
  try {
    return await Promise.all(tasks);
  } finally {
    await Promise.allSettled(tasks);
    await trace.stop();
  }
}

function traceStatus(client: Client, everyMs = 50): StatusTrace {
  const samples: StatusTrace["samples"] = [];
  let stopped = false;
  const loop = (async () => {
    while (!stopped && !client.signal?.aborted) {
      const start = now();
      try {
        const status = await client.run(client.SyncStatus());
        samples.push({
          at: start,
          ms: now() - start,
          syncing: status.syncing,
          phase: status.progress?.phase ?? null,
          state: status.state,
          lastApply: status.lastApply ?? null,
        });
      } catch {
        samples.push({
          at: start,
          ms: now() - start,
          syncing: false,
          phase: "failed",
          state: "failed",
          lastApply: null,
        });
      }
      await wait(everyMs);
    }
  })();
  return {
    samples,
    stop: async () => {
      stopped = true;
      await loop;
    },
  };
}

const phaseAt = (trace: StatusTrace, at: number) => {
  let phase = "idle";
  for (const sample of trace.samples) {
    if (sample.at > at) break;
    phase = sample.syncing ? (sample.phase ?? "syncing") : "idle";
  }
  return phase;
};

const statusSummary = (trace: StatusTrace) => {
  const phases: string[] = [];
  for (const sample of trace.samples) {
    const label = `${sample.state}/${sample.syncing ? (sample.phase ?? "syncing") : "idle"}`;
    if (phases.at(-1) !== label) phases.push(label);
  }
  return {
    phases,
    statusMaxMs: round(
      Math.max(0, ...trace.samples.map((sample) => sample.ms)),
    ),
  };
};

const percentile = (values: readonly number[], share: number) => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return round(
    sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? 0,
  );
};

interface Interaction {
  readonly op: "keystroke" | "citation" | "query";
  readonly start: number;
  readonly end: number;
  readonly ok: boolean;
  readonly phase: string;
  readonly title?: string | null;
}

async function interact(
  client: Client,
  {
    trace,
    paper,
    durationMs,
    during,
    finalTitle,
    firstEditorInput,
    ops = ["keystroke", "citation", "query"],
  }: {
    trace: StatusTrace;
    paper: PaperProbe;
    durationMs: number;
    finalTitle?: string;
    firstEditorInput?: Awaited<ReturnType<typeof prepareEditorInput>>;
    during: Promise<unknown> | null;
    ops?: readonly string[];
  },
) {
  const probes = probesFor(paper);
  const events: Interaction[] = [];
  const pending = new Set<Promise<unknown>>();
  const from = now();
  let done = during === null;
  let endAt = from + durationMs;
  void during
    ?.then(
      () => undefined,
      () => undefined,
    )
    .finally(() => {
      done = true;
      endAt = Math.max(endAt, now() + 2_000);
    });
  const latestInput = ops.includes("latest-input");
  let currentInput: AbortController | undefined;
  let superseded = 0;
  const issue = (
    op: Interaction["op"],
    send: () => Promise<{ ok: boolean; title?: string | null }>,
    signal?: AbortSignal,
  ) => {
    const start = now();
    const phase = phaseAt(trace, start);
    const record = (answer: { ok: boolean; title?: string | null }) => {
      if (signal?.aborted) {
        superseded++;
        return;
      }
      events.push({ op, start, end: now(), phase, ...answer });
    };
    const promise = send()
      .then(record, () => record({ ok: false }))
      .finally(() => pending.delete(promise));
    pending.add(promise);
  };
  const editor = (async () => {
    if (!firstEditorInput) return;
    const samples = [await firstEditorInput()];
    while ((!done || now() < endAt) && !client.signal?.aborted) {
      const finish = await preparePaperInput(client, paper);
      samples.push(await finish());
    }
    return samples;
  })();
  let keystroke = 0;
  let lastCitation = 0;
  let lastQuery = 0;
  while ((!done || now() < endAt) && !client.signal?.aborted) {
    const text = paper.title.slice(0, (keystroke % paper.title.length) + 1);
    keystroke++;
    if (latestInput || ops.includes("keystroke")) {
      if (latestInput) {
        currentInput?.abort();
        currentInput = new AbortController();
      }
      const signal = currentInput?.signal;
      issue(
        "keystroke",
        () =>
          search(client, paper, { text, signal }).then((answer) => ({
            ok: true,
            title: answer.title,
          })),
        signal,
      );
    }
    if (ops.includes("citation") && now() - lastCitation >= 1_000) {
      lastCitation = now();
      issue("citation", () => probes[1]!.send(client));
    }
    if (ops.includes("query") && now() - lastQuery >= 2_000) {
      lastQuery = now();
      issue("query", () => probes[2]!.send(client));
    }
    await wait(120);
  }
  let finalInput;
  if (latestInput) {
    currentInput?.abort();
    const start = now();
    const title = finalTitle ?? paper.title;
    const answer = await search(client, paper, { text: title });
    finalInput = {
      ms: round(now() - start),
      correct: answer.found && answer.title === title,
      title,
    };
  }
  await Promise.all(pending);
  const ends = events.map((event) => event.end).sort((a, b) => a - b);
  let gap = 0;
  let previous = from;
  for (const end of ends) {
    gap = Math.max(gap, end - previous);
    previous = end;
  }
  return {
    events,
    editor: await editor,
    longestGapMs: round(gap),
    from,
    latestInput: finalInput && { issued: keystroke, superseded, finalInput },
  };
}

function interactionCells(
  ctx: PerceivedContext,
  result: Awaited<ReturnType<typeof interact>>,
  {
    moment,
    label,
    committedAt,
    newTitle,
  }: {
    moment: string;
    label: string;
    committedAt: number | null;
    newTitle: string | null;
  },
) {
  const byOp = new Map<string, Interaction[]>();
  for (const event of result.events) {
    const list = byOp.get(event.op) ?? [];
    list.push(event);
    byOp.set(event.op, list);
  }
  for (const [op, list] of byOp) {
    const ms = list.map((event) => event.end - event.start);
    ctx.cells.push({
      moment,
      label,
      metric: `${op} p50`,
      value: percentile(ms, 0.5),
      unit: "ms",
    });
    ctx.cells.push({
      moment,
      label,
      metric: `${op} p95`,
      value: percentile(ms, 0.95),
      unit: "ms",
    });
    ctx.cells.push({
      moment,
      label,
      metric: `${op} max`,
      value: ms.length ? round(Math.max(...ms)) : null,
      unit: "ms",
    });
    ctx.cells.push({
      moment,
      label,
      metric: `${op} failed`,
      value: list.filter((event) => !event.ok).length,
      unit: "count",
    });
    ctx.cells.push({
      moment,
      label,
      metric: `${op} count`,
      value: list.length,
      unit: "count",
    });
  }
  ctx.cells.push({
    moment,
    label,
    metric: "longest gap with no answer",
    value: result.longestGapMs,
    unit: "ms",
  });
  if (committedAt !== null && newTitle !== null) {
    const after = result.events.filter(
      (event) =>
        event.op === "keystroke" &&
        event.start > committedAt &&
        event.title != null,
    );
    ctx.cells.push({
      moment,
      label,
      metric: "old data after commit",
      value: after.filter((event) => event.title !== newTitle).length,
      unit: "count",
      note: `of ${after.length} answers that held ${(ctx.target ?? UNIFORM_PAPER).key}`,
    });
  }
  const phases: Record<
    string,
    { n: number; p95: number | null; max: number | null }
  > = {};
  for (const phase of new Set(result.events.map((event) => event.phase))) {
    const ms = result.events
      .filter((event) => event.phase === phase && event.op === "keystroke")
      .map((event) => event.end - event.start);
    phases[phase] = {
      n: ms.length,
      p95: percentile(ms, 0.95),
      max: ms.length ? round(Math.max(...ms)) : null,
    };
  }
  ctx.details[`${label} keystrokes by phase`] = phases;
}

async function storageCells(ctx: PerceivedContext, label: string) {
  const estimate = await navigator.storage?.estimate?.();
  const files: PoolFile[] = await listOrigin(ctx.poolDirectory);
  ctx.cells.push({
    moment: "cost",
    label,
    metric: "storage usage (estimate)",
    value: estimate?.usage ?? null,
    unit: "bytes",
  });
  ctx.cells.push({
    moment: "cost",
    label,
    metric: "pool files",
    value: files.reduce((sum, file) => sum + Math.max(0, file.bytes), 0),
    unit: "bytes",
    note: files
      .map((file) => `${file.path.split("/").pop()}=${file.bytes}`)
      .join(" "),
  });
}

const stats = async (ctx: PerceivedContext) =>
  (await ctx.control.stats()) as { requests: number; bytes: number };

const lastApplyOf = (status: {
  lastApply?: {
    committedAt: number;
    applyMillis: number;
    indexMillis: number;
    closedMillis: number;
  };
}) => status.lastApply ?? null;

export async function perceivedStep(
  ctx: PerceivedContext,
  worker: Worker,
  step: PerceivedStep,
): Promise<Worker | null> {
  const client = worker.client;
  const paper = ctx.target ?? UNIFORM_PAPER;
  ctx.log(`${step.kind} ${step.label}`);
  switch (step.kind) {
    case "first-answers": {
      const trace = traceStatus(client, 200);
      const from = now();
      const refresh = client
        .run(client.Refresh())
        .then(() => round(now() - from));
      const [answers, syncMs] = await settleMeasuredPair(
        firstAnswers(client, from, paper),
        refresh,
        trace,
      );
      for (const [name, answer] of Object.entries(answers))
        ctx.cells.push({
          moment: "first setup",
          label: step.label,
          metric: `first ${name} answer`,
          value: answer.firstMs,
          unit: "ms",
          note: `${answer.attempts} attempts, ${answer.failures} failed${answer.lastError ? `, last ${answer.lastError}` : ""}`,
        });
      ctx.cells.push({
        moment: "first setup",
        label: step.label,
        metric: "sync done (Refresh answered)",
        value: syncMs,
        unit: "ms",
      });
      if (ctx.target && step.label === "first-build") {
        const complete = await client.run(client.SyncStatus());
        ctx.details.workloadSync = {
          from,
          end: from + syncMs,
          apply: complete.lastApply ?? null,
          versions: complete.libraries.map((entry) => [
            `${entry.library.type}:${entry.library.id}`,
            entry.committedVersion,
          ]),
        };
        ctx.details.remote = await ctx.control.stats();
      }
      const summary = statusSummary(trace);
      ctx.cells.push({
        moment: "first setup",
        label: step.label,
        metric: "status max",
        value: summary.statusMaxMs,
        unit: "ms",
      });
      ctx.details[`${step.label} status phases`] = summary.phases;
      const apply = lastApplyOf(await client.run(client.SyncStatus()));
      ctx.cells.push({
        moment: "first setup",
        label: step.label,
        metric: "apply (supporting)",
        value: apply ? round(apply.applyMillis) : null,
        unit: "ms",
      });
      ctx.cells.push({
        moment: "first setup",
        label: step.label,
        metric: "index step of the apply (supporting)",
        value: apply ? round(apply.indexMillis) : null,
        unit: "ms",
      });
      ctx.details[`${step.label} storage before`] = ctx.storage;
      return worker;
    }
    case "restart": {
      await worker.close();
      const from = now();
      const next = await ctx.openWorker();
      const started = round(now() - from);
      const answers = await firstAnswers(next.client, from, paper);
      for (const [name, answer] of Object.entries(answers))
        ctx.cells.push({
          moment: "start with stored library",
          label: step.label,
          metric: `first ${name} answer`,
          value: answer.firstMs,
          unit: "ms",
          note: `${answer.attempts} attempts`,
        });
      ctx.cells.push({
        moment: "start with stored library",
        label: step.label,
        metric: "Worker start (RPC client ready)",
        value: started,
        unit: "ms",
      });
      for (const probe of probesFor(paper)) {
        const at = now();
        await probe.send(next.client).catch(() => undefined);
        ctx.cells.push({
          moment: "start with stored library",
          label: step.label,
          metric: `second ${probe.name} answer`,
          value: round(now() - at),
          unit: "ms",
        });
      }
      return next;
    }
    case "unchanged-sync": {
      const before = await stats(ctx);
      const from = now();
      await client.run(client.Refresh());
      const after = await stats(ctx);
      ctx.cells.push({
        moment: "cost",
        label: step.label,
        metric: "unchanged sync time",
        value: round(now() - from),
        unit: "ms",
      });
      ctx.cells.push({
        moment: "cost",
        label: step.label,
        metric: "unchanged sync response bytes",
        value: after.bytes - before.bytes,
        unit: "bytes",
      });
      ctx.cells.push({
        moment: "cost",
        label: step.label,
        metric: "unchanged sync requests",
        value: after.requests - before.requests,
        unit: "count",
      });
      return worker;
    }
    case "freshness": {
      const title = `${paper.title}, revision ${step.round}`;
      const trace = traceStatus(client, 50);
      const from = now();
      const refresh = client
        .run(client.Refresh())
        .then(() => round(now() - from));
      let freshMs: number | null = null;
      let reads = 0;
      const scan = (async () => {
        while (now() - from < 300_000) {
          client.signal?.throwIfAborted();
          reads++;
          const key = formatIndexedKey(paper.key, null);
          const items = await client
            .run(client.ItemsByIndexedKeys({ indexedKeys: [key] }))
            .catch(() => null);
          const fields = items?.get(key)?.fields;
          if (fields && "title" in fields && fields.title === title) {
            freshMs = round(now() - from);
            break;
          }
          await wait(20);
        }
      })();
      const [, syncMs] = await settleMeasuredPair(scan, refresh, trace);
      const apply = lastApplyOf(await client.run(client.SyncStatus()));
      const moment = "freshness";
      ctx.cells.push({
        moment,
        label: step.label,
        metric: "sync start to a read with the new title",
        value: freshMs,
        unit: "ms",
        note: `${reads} reads`,
      });
      ctx.cells.push({
        moment,
        label: step.label,
        metric: "sync done (Refresh answered)",
        value: syncMs,
        unit: "ms",
      });
      ctx.cells.push({
        moment,
        label: step.label,
        metric: "apply (supporting)",
        value: apply ? round(apply.applyMillis) : null,
        unit: "ms",
      });
      ctx.cells.push({
        moment,
        label: step.label,
        metric: "index step of the apply (supporting)",
        value: apply ? round(apply.indexMillis) : null,
        unit: "ms",
      });
      ctx.cells.push({
        moment,
        label: step.label,
        metric: "read gate closed (supporting)",
        value: apply ? round(apply.closedMillis) : null,
        unit: "ms",
      });
      ctx.cells.push({
        moment,
        label: step.label,
        metric: "status max (supporting)",
        value: statusSummary(trace).statusMaxMs,
        unit: "ms",
      });
      return worker;
    }
    case "interact": {
      const trace = traceStatus(client, 50);
      try {
        const prior =
          ctx.target && step.sync
            ? await client.run(client.SyncStatus())
            : null;
        const firstEditorInput = step.ops?.includes("editor-input")
          ? await preparePaperInput(client, paper)
          : undefined;
        const from = now();
        let syncEnd = from;
        const during = step.sync
          ? client.run(client.Refresh()).then(() => {
              syncEnd = now();
            })
          : null;
        const check =
          ctx.witness && during
            ? during.then(async () => {
                const witness =
                  step.label === "edited-during-download"
                    ? (
                        (await ctx.control.stats()) as {
                          witness: WorkloadWitness;
                        }
                      ).witness
                    : ctx.witness!;
                let result = await currentWitness(client, witness);
                const firstCorrect = result.ok;
                const firstMs = now() - from;
                let attempts = 1;
                while (!result.ok && now() - from < 60_000) {
                  client.signal?.throwIfAborted();
                  await wait(100);
                  result = await currentWitness(client, witness);
                  attempts++;
                }
                const elapsed = now() - from;
                return {
                  ok: result.ok,
                  observed: result.observed,
                  expected: witness,
                  firstCorrect,
                  firstMs,
                  attempts,
                  ms: elapsed,
                  key: witness.key,
                };
              })
            : null;
        const newTitle =
          step.round === undefined
            ? null
            : `${paper.title}, revision ${step.round}`;
        const interaction = interact(client, {
          trace,
          paper,
          durationMs: step.durationMs ?? 8_000,
          ...(firstEditorInput && { firstEditorInput }),
          finalTitle: newTitle ?? paper.title,
          during,
          ...(step.ops && { ops: step.ops }),
        });
        const [result, witness] = await settleMeasuredPair(
          interaction.then(async (answer) => {
            await trace.stop();
            return answer;
          }),
          check,
          trace,
        );
        if (result.editor) {
          const samples = result.editor.filter(
            (sample) => !step.sync || sample.start <= syncEnd,
          );
          const latencies = samples
            .map((s) => s.end - s.start)
            .sort((a, b) => a - b);
          const failed = samples.filter((s) => !s.correct).length;
          ctx.details.editor = {
            key: paper.key,
            title: paper.title,
            samples: result.editor,
            syncEnd,
          };
          const moment = step.sync ? "work during a sync" : "work at idle";
          ctx.cells.push(
            {
              moment,
              label: step.label,
              metric: "last keystroke to correct answer p95",
              value:
                failed || latencies.length === 0
                  ? null
                  : round(latencies[Math.ceil(latencies.length * 0.95) - 1]!),
              unit: "ms",
            },
            {
              moment,
              label: step.label,
              metric: "editor final count",
              value: samples.length,
              unit: "count",
            },
            {
              moment,
              label: step.label,
              metric: "editor final failed",
              value: failed,
              unit: "count",
            },
          );
        }
        if (result.latestInput)
          ctx.details[`${step.label} latest input`] = result.latestInput;
        const apply = step.sync
          ? lastApplyOf(await client.run(client.SyncStatus()))
          : null;
        if (witness) {
          ctx.details.witness = witness;
          ctx.cells.push({
            moment: "freshness",
            label: step.label,
            metric: "sync start to verified record",
            value: witness.ok ? round(witness.ms) : null,
            unit: "ms",
          });
        }
        if (ctx.target && prior) {
          ctx.details.remote = await ctx.control.stats();
          const complete = await client.run(client.SyncStatus());
          const current = complete.lastApply;
          ctx.details.workloadSync = {
            from,
            end: syncEnd,
            apply:
              current && current.sequence !== prior.lastApply?.sequence
                ? current
                : null,
            versions: complete.libraries.map((entry) => [
              `${entry.library.type}:${entry.library.id}`,
              entry.committedVersion,
            ]),
          };
        }
        interactionCells(ctx, result, {
          moment: step.sync ? "work during a sync" : "work at idle",
          label: step.label,
          committedAt: apply?.committedAt ?? null,
          newTitle,
        });
        ctx.cells.push({
          moment: step.sync ? "work during a sync" : "work at idle",
          label: step.label,
          metric: "status max (supporting)",
          value: statusSummary(trace).statusMaxMs,
          unit: "ms",
        });
        if (step.sync)
          ctx.details[`${step.label} status phases`] =
            statusSummary(trace).phases;
        if (ctx.witness && witness && !witness.ok) {
          await worker.close();
          const next = await ctx.openWorker();
          ctx.details.reopenedWitness = await currentWitness(
            next.client,
            ctx.witness,
          );
          return next;
        }
        return worker;
      } finally {
        await trace.stop();
      }
    }
    case "stop": {
      const refresh = client.run(client.Refresh()).then(
        () => "finished",
        (error: unknown) => String((error as { _tag?: string })?._tag ?? error),
      );
      let syncId: number | null = null;
      let phase: string | null = null;
      const waitFrom = now();
      while (now() - waitFrom < 60_000) {
        client.signal?.throwIfAborted();
        const status = await client.run(client.SyncStatus());
        if (status.syncing && status.syncId !== null) {
          syncId = status.syncId;
          phase = status.progress?.phase ?? null;
          break;
        }
        await wait(10);
      }
      if (syncId === null) {
        ctx.cells.push({
          moment: "stop",
          label: step.label,
          metric: "Stop sync to stopped",
          value: null,
          unit: "ms",
          note: "no sync seen",
        });
        await refresh;
        return worker;
      }
      const from = now();
      const accepted = await client.run(client.StopSync({ syncId }));
      const answered = round(now() - from);
      let stoppedMs: number | null = null;
      while (now() - from < 60_000) {
        client.signal?.throwIfAborted();
        const status = await client.run(client.SyncStatus());
        if (!status.syncing) {
          stoppedMs = round(now() - from);
          break;
        }
        await wait(10);
      }
      const outcome = await refresh;
      ctx.cells.push({
        moment: "stop",
        label: step.label,
        metric: "StopSync answered",
        value: answered,
        unit: "ms",
        note: `accepted ${accepted}, sent in phase ${phase}`,
      });
      ctx.cells.push({
        moment: "stop",
        label: step.label,
        metric: "Stop sync to stopped (status)",
        value: stoppedMs,
        unit: "ms",
        note: `Refresh: ${outcome}`,
      });
      return worker;
    }
    case "remove": {
      const from = now();
      await client.run(client.RemoveReplica());
      ctx.cells.push({
        moment: "stop",
        label: step.label,
        metric: "Remove data to done",
        value: round(now() - from),
        unit: "ms",
      });
      ctx.details[`${step.label} files after`] = await listOrigin(
        ctx.poolDirectory,
      );
      return worker;
    }
    case "storage":
      await storageCells(ctx, step.label);
      return worker;
  }
}
