import type { ServedCase } from "#__fixtures__/library.ts";
import type { ReplicaWorker } from "#__fixtures__/miniflare.ts";
import type {
  Call,
  CallRecord,
  LifecycleProbe,
  StopPoint,
} from "#__fixtures__/worker.ts";
import type { CliArguments, ReplicaStatus, SyncRequest } from "#interface.ts";
import { isDeepStrictEqual } from "node:util";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import {
  newApiKey,
  READ_ALL_ACCESS,
} from "@zotlit/web-library/fake-zotero-api/scenario";
import type { WorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";
import { startWorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";

import {
  answered,
  copyDigest,
  serveCase,
  syncToEnd,
  waitForEnd,
} from "#__fixtures__/library.ts";
import { startReplicaWorker } from "#__fixtures__/miniflare.ts";

/** 10 items in the user library and two groups: each sync is short, so the test can make hundreds. */
const CASE = "small@0.02#1/scattered-edits";
const QUERY: CliArguments = { fields: '["key"]', limit: "1" };
const ANSWER_LIMIT_MS = 30_000;
const END_LIMIT_MS = 60_000;
const CONCURRENCY = 6;

const INVARIANT = {
  answers:
    "each call answers within a bound; a read answers rows, or source-unavailable with the status",
  eraseAnswers:
    "erase() is idempotent: each call answers with no error, on a new object, twice, and two at one time",
  syncingHasWork: "the state syncing means that an alarm is set or a sync runs",
  ends: "a sync that started ends in ready, refused or failed within a bound",
  erased:
    "when erase() answered, the storage holds no row of a copy, and status() says never-synced until the next sync",
  syncAnswer: "a sync() never answers syncing when no sync will run",
  noErasedRows: "no read answers rows of a copy that an erase removed",
  stored:
    "what the object stores agrees with what it holds: after the next sync, a restart keeps status()",
  clean:
    "after any sequence, one more sync() ends ready with a copy equal to a clean copy",
} as const;

const CALLS: readonly Call[] = ["query", "sync", "erase"];
const sequencesOf = (length: number): Call[][] =>
  length === 0
    ? [[]]
    : sequencesOf(length - 1).flatMap((head) =>
        CALLS.map((call) => [...head, call]),
      );
const SEQUENCES = [1, 2, 3].flatMap(sequencesOf);
const MODES = ["one turn", "own turns"] as const;
type Mode = (typeof MODES)[number];

let server: WorkloadServer;
let served: ServedCase;
let worker: ReplicaWorker;
let clean: Awaited<ReturnType<typeof copyDigest>>;
/** The requests of a first sync. A sync held at the last one holds each commit before it in memory. */
let firstSyncRequests: number;

const digest = (object: string) => copyDigest(worker, object, [""]);

beforeAll(async () => {
  server = await startWorkloadServer();
  served = await serveCase(server, CASE);
  worker = await startReplicaWorker({ api: served.baseUrl });
  const before = server.requests();
  expect((await syncToEnd(worker, "clean", served)).state).toBe("ready");
  firstSyncRequests = server.requests() - before;
  clean = await digest("clean");
  expect(clean.rows).toBeGreaterThan(0);
});

afterAll(async () => {
  await worker?.[Symbol.asyncDispose]();
  await server?.close();
});

const messageOf = (error: unknown) =>
  Error.isError(error) ? error.message : String(error);

/** A request with a key of its own, so that `holdKey` holds the requests of one object. */
function ownRequest(): SyncRequest {
  const apiKey = newApiKey();
  server.api.addKey(apiKey, READ_ALL_ACCESS);
  return { userID: served.userID, apiKey };
}

const NO_HOLD = () => undefined;

async function holdSync(object: string, request: SyncRequest, after = 0) {
  const { held, release } = worker.holdKey(request.apiKey, after);
  await worker.call(object, "sync", request);
  await answered("the first request of the held sync", held);
  return release;
}

async function syncReady(object: string, request: SyncRequest) {
  const status = await syncToEnd(worker, object, request);
  if (status.state !== "ready") throw new Error(JSON.stringify(status));
}

interface StartState {
  readonly name: string;
  /** Puts the object in the state, and gives the release of its hold. */
  readonly setUp: (object: string, request: SyncRequest) => Promise<() => void>;
}

const START_STATES: readonly StartState[] = [
  { name: "new", setUp: async () => NO_HOLD },
  {
    name: "ready",
    setUp: async (object, request) => {
      await syncReady(object, request);
      return NO_HOLD;
    },
  },
  {
    name: "a first sync held at its first request",
    setUp: (object, request) => holdSync(object, request),
  },
  {
    name: "a first sync held at its last request",
    setUp: (object, request) =>
      holdSync(object, request, firstSyncRequests - 1),
  },
  {
    name: "a later sync held",
    setUp: async (object, request) => {
      await syncReady(object, request);
      return holdSync(object, request);
    },
  },
  {
    name: "a first sync refused",
    setUp: async (object, request) => {
      const refused = await syncToEnd(worker, object, {
        ...request,
        apiKey: "a key that Zotero does not know",
      });
      if (refused.state !== "refused") throw new Error(JSON.stringify(refused));
      return NO_HOLD;
    },
  },
];

const callOf = (object: string, call: Call, request: SyncRequest) =>
  call === "query"
    ? worker.call(object, "query", QUERY)
    : call === "sync"
      ? worker.call(object, "sync", request)
      : worker.call(object, "erase");

/** Each call in a turn of its own, after the answer of the call before it. A status() between two calls could change the object, so the status at an erase is read after the last call only. */
async function inOwnTurns(
  object: string,
  sequence: readonly Call[],
  request: SyncRequest,
): Promise<CallRecord[]> {
  const records: CallRecord[] = [];
  for (const [index, call] of sequence.entries())
    try {
      const answer = await answered(
        `${call} of ${object}`,
        callOf(object, call, request),
        ANSWER_LIMIT_MS,
      );
      records.push(
        call === "erase"
          ? {
              call,
              copyRows: await worker.call<number>(object, "copyRows"),
              ...(index === sequence.length - 1 && {
                status: await worker.call<ReplicaStatus>(object, "status"),
              }),
            }
          : { call, answer },
      );
    } catch (error) {
      records.push({ call, error: messageOf(error) });
    }
  return records;
}

function inOneTurn(
  object: string,
  sequence: readonly Call[],
  request: SyncRequest,
): Promise<CallRecord[]> {
  return answered(
    `${sequence.join(", ")} of ${object}`,
    worker.call<CallRecord[]>(object, "inOneTurn", {
      calls: sequence,
      request,
      query: QUERY,
      limitMs: ANSWER_LIMIT_MS,
    }),
    ANSWER_LIMIT_MS * 2,
  );
}

interface ReadAnswer {
  readonly ok: boolean;
  readonly diagnostic?: { readonly code: string; readonly replica?: unknown };
}

const isReadAnswer = (answer: ReadAnswer) =>
  answer.ok ||
  (answer.diagnostic?.code === "source-unavailable" &&
    answer.diagnostic.replica !== undefined);

/** The calls before a read leave no copy: an erase, and no sync after it. */
const erasedBefore = (before: readonly Call[]) => {
  const erase = before.lastIndexOf("erase");
  return erase !== -1 && !before.slice(erase).includes("sync");
};

class Violations {
  readonly found: string[] = [];
  readonly object: string;
  constructor(object: string) {
    this.object = object;
  }
  hold(invariant: string, ok: boolean, detail?: unknown): boolean {
    if (!ok)
      this.found.push(
        `${this.object}: ${invariant}: ${JSON.stringify(detail)}`,
      );
    return ok;
  }
}

/** The invariants that hold once each call answered and each hold is released, then one more sync and its copy. */
async function checkEnd(
  violations: Violations,
  request: SyncRequest,
  { promisedSync, erased }: { promisedSync: boolean; erased: boolean },
) {
  const { object } = violations;
  const probe = await worker.call<LifecycleProbe>(object, "lifecycleProbe");
  if (
    !violations.hold(
      INVARIANT.syncingHasWork,
      probe.status.state !== "syncing" ||
        probe.alarmAt !== null ||
        probe.alarmRuns > 0,
      probe,
    )
  )
    return;
  const end = await waitForEnd(worker, object, END_LIMIT_MS).catch(
    (error: unknown) => {
      violations.hold(INVARIANT.ends, false, messageOf(error));
    },
  );
  if (end === undefined) return;
  violations.hold(
    INVARIANT.syncAnswer,
    !promisedSync || end.state !== "never-synced",
    end,
  );
  const copyRows = await worker.call<number>(object, "copyRows");
  violations.hold(
    INVARIANT.erased,
    !erased || (copyRows === 0 && end.state === "never-synced"),
    { copyRows, end },
  );
  const next = await syncToEnd(worker, object, request).catch(
    (error: unknown) => ({ state: messageOf(error) }),
  );
  violations.hold(
    INVARIANT.clean,
    next.state === "ready" && isDeepStrictEqual(await digest(object), clean),
    next,
  );
  await worker.call(object, "restart").catch(() => undefined);
  const restarted = await worker.call<ReplicaStatus>(object, "status");
  violations.hold(INVARIANT.stored, isDeepStrictEqual(restarted, next), {
    next,
    restarted,
  });
}

async function runSequence(
  start: StartState,
  mode: Mode,
  sequence: readonly Call[],
): Promise<string[]> {
  const violations = new Violations(
    `${start.name} / ${mode} / ${sequence.join(", ")}`,
  );
  const { object } = violations;
  const request = ownRequest();
  const release = await start.setUp(object, request);
  let records: CallRecord[];
  try {
    records =
      mode === "one turn"
        ? await inOneTurn(object, sequence, request)
        : await inOwnTurns(object, sequence, request);
  } finally {
    release();
  }
  let promisedSync = false;
  for (const [index, record] of records.entries()) {
    const before = sequence.slice(0, index);
    const after = sequence.slice(index + 1);
    const answer =
      record.call === "query" && record.error === undefined
        ? (JSON.parse(String(record.answer)) as ReadAnswer)
        : undefined;
    violations.hold(
      record.call === "erase" ? INVARIANT.eraseAnswers : INVARIANT.answers,
      record.error === undefined &&
        (answer === undefined || isReadAnswer(answer)),
      record.error ?? answer,
    );
    if (record.call === "erase" && record.error === undefined)
      violations.hold(
        INVARIANT.erased,
        record.copyRows === 0 &&
          (after.includes("sync") ||
            record.status === undefined ||
            record.status.state === "never-synced"),
        record,
      );
    if (answer !== undefined)
      violations.hold(
        INVARIANT.noErasedRows,
        !(answer.ok && erasedBefore(before)),
        answer,
      );
    if (
      record.call === "sync" &&
      (record.answer as ReplicaStatus | undefined)?.state === "syncing" &&
      !after.includes("erase")
    )
      promisedSync = true;
  }
  await checkEnd(violations, request, {
    promisedSync,
    erased: erasedBefore(sequence),
  });
  return violations.found;
}

async function inPool<T>(
  items: readonly T[],
  run: (item: T) => Promise<readonly string[]>,
): Promise<string[]> {
  const found: string[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      while (next < items.length) {
        const item = items[next++]!;
        found.push(
          ...(await run(item).catch((error: unknown) => [
            `${JSON.stringify(item)}: the case failed: ${messageOf(error)}`,
          ])),
        );
      }
    }),
  );
  return found;
}

const CASES = START_STATES.flatMap((start) =>
  MODES.flatMap((mode) =>
    SEQUENCES.map((sequence) => ({ start, mode, sequence })),
  ),
);

describe("the lifecycle of the Replica under each order of calls", () => {
  test(`each sequence of up to three calls from query, sync and erase, from each start state, in one turn and in turns of their own (${CASES.length} sequences)`, async () => {
    expect(
      await inPool(CASES, ({ start, mode, sequence }) =>
        runSequence(start, mode, sequence),
      ),
    ).toEqual([]);
  });

  const STOPS: readonly {
    readonly start: string;
    readonly erase: boolean;
    readonly effects: readonly StopPoint["effect"][];
  }[] = [
    { start: "ready", erase: true, effects: ["close-source", "delete-all"] },
    {
      start: "a later sync held",
      erase: true,
      effects: ["close-source", "delete-all"],
    },
    {
      start: "a first sync held at its first request",
      erase: false,
      effects: ["save", "close-source"],
    },
    {
      start: "a later sync held",
      erase: false,
      effects: ["save", "close-source"],
    },
  ];
  const STOP_CASES = STOPS.flatMap(({ start, erase, effects }) =>
    effects.flatMap((effect) =>
      (["before", "after"] as const).map((when) => ({
        start: START_STATES.find(({ name }) => name === start)!,
        erase,
        point: { effect, when },
      })),
    ),
  );

  test(`a stop before and after each effect of an erase and of the end of a sync (${STOP_CASES.length} stops)`, async () => {
    expect(
      await inPool(STOP_CASES, async ({ start, erase, point }) => {
        const violations = new Violations(
          `${start.name} / ${erase ? "erase" : "the end of the sync"}, stopped ${point.when} ${point.effect}`,
        );
        const { object } = violations;
        const request = ownRequest();
        const release = await start.setUp(object, request);
        const incarnation = await worker.call(object, "incarnation");
        await worker.call(object, "stopAt", point);
        if (erase)
          await answered(
            `erase of ${object}`,
            worker.call(object, "erase").catch(() => undefined),
            ANSWER_LIMIT_MS,
          );
        release();
        const stopped = await waitForEnd(worker, object, END_LIMIT_MS);
        violations.hold(
          "the object stopped",
          (await worker.call(object, "incarnation")) !== incarnation,
        );
        const read = JSON.parse(
          await worker.call<string>(object, "query", QUERY),
        ) as ReadAnswer;
        violations.hold(
          INVARIANT.noErasedRows,
          read.ok ===
            (stopped.state !== "never-synced" && stopped.copy !== null),
          { stopped, read },
        );
        await answered("erase", worker.call(object, "erase"), ANSWER_LIMIT_MS);
        await checkEnd(violations, request, {
          promisedSync: false,
          erased: true,
        });
        return violations.found;
      }),
    ).toEqual([]);
  });
});
