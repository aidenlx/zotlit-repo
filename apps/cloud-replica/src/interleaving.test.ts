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
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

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

const SHORT_SYNC_CASE = "small@0.02#1/scattered-edits";
const QUERY: CliArguments = { fields: '["key"]', limit: "1" };
const ANSWER_LIMIT_MS = 30_000;
const END_LIMIT_MS = 60_000;
const CONCURRENCY = 6;

const INVARIANT = {
  answers:
    "each call answers within a bound; a read answers rows, or source-unavailable with a status that names no copy",
  eraseAnswers:
    "erase() is idempotent: each call answers with no error, on a new object, twice, and two at one time",
  syncingHasWork:
    "the state syncing means that an alarm is set or a sync runs, also between two slices of a sync",
  ends: "a sync that started ends in ready, refused or failed within a bound",
  erased:
    "when erase() answered, the storage holds no row of a copy, and status() says never-synced until the next sync",
  syncRuns:
    "a sync() asked for after the last erase runs, also when it is asked for during an erase: the object does not end never-synced",
  sourceCloses:
    "the source closes at an erase and at the end of a sync: when erase() answers, or an alarm answers and no sync continues, no source is open",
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
let firstSyncRequests: number;

const ONE_ANSWER_FOR_EACH_TABLE = [""];
const digest = (object: string) =>
  copyDigest(worker, object, ONE_ANSWER_FOR_EACH_TABLE);

beforeAll(async () => {
  server = await startWorkloadServer();
  served = await serveCase(server, SHORT_SYNC_CASE);
  worker = await startReplicaWorker({ api: served.baseUrl });
  const before = server.requests();
  expect((await syncToEnd(worker, "clean", served)).state).toBe("ready");
  firstSyncRequests = server.requests() - before;
  server.api.inject({
    match: ({ path }) =>
      path.startsWith("/users/") && otherUsers.has(Number(path.split("/")[2])),
    times: Number.MAX_SAFE_INTEGER,
    answer: {
      status: 400,
      headers: { "Zotero-API-Version": "3" },
      body: "Bad Request",
    },
  });
  clean = await digest("clean");
  expect(clean.rows).toBeGreaterThan(0);
});

afterAll(async () => {
  await worker?.[Symbol.asyncDispose]();
  await server?.close();
});

const messageOf = (error: unknown) =>
  Error.isError(error) ? error.message : String(error);

const otherUsers = new Set<number>();

function refusedUserRequest(): SyncRequest {
  const userID = 900_000 + otherUsers.size;
  otherUsers.add(userID);
  const apiKey = newApiKey();
  server.api.addKey(
    apiKey,
    { user: READ_ALL_ACCESS.user },
    { userID, username: `user ${userID}` },
  );
  return { userID, apiKey };
}

function requestWithOwnKey(): SyncRequest {
  const apiKey = newApiKey();
  server.api.addKey(apiKey, READ_ALL_ACCESS);
  return { userID: served.userID, apiKey };
}

type Release = () => void;
const NO_HOLD: Release = () => undefined;

async function holdSync(
  object: string,
  request: SyncRequest,
  passFirst = 0,
): Promise<Release> {
  const { held, release } = worker.holdKey(request.apiKey, passFirst);
  await worker.call(object, "sync", request);
  await answered("the first request of the held sync", held);
  return release;
}

async function holdConfirm(
  object: string,
  request: SyncRequest,
): Promise<Release> {
  await worker.call(object, "holdConfirms");
  await worker.call(object, "sync", request);
  await answered(
    "the first wait for the confirm",
    worker.call(object, "confirmHeld"),
  );
  return () =>
    void worker.call(object, "releaseConfirms").catch(() => undefined);
}

async function syncReady(object: string, request: SyncRequest) {
  const status = await syncToEnd(worker, object, request);
  if (status.state !== "ready") throw new Error(JSON.stringify(status));
}

interface StartState {
  readonly name: string;
  readonly setUp: (object: string, request: SyncRequest) => Promise<Release>;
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
    name: "a first sync held at its last request, its commits in memory",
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
    name: "a sync for another Zotero user that emptied the copy and failed",
    setUp: async (object, request) => {
      await syncReady(object, request);
      const failed = await syncToEnd(worker, object, refusedUserRequest());
      if (failed.state !== "failed" || failed.copy !== null)
        throw new Error(JSON.stringify(failed));
      return NO_HOLD;
    },
  },
  {
    name: "ready, then a build with another replica stamp",
    setUp: async (object, request) => {
      await syncReady(object, request);
      await worker.call(object, "restartAsBuild").catch(() => undefined);
      return NO_HOLD;
    },
  },
  {
    name: "ready, then the store lost the copy behind the saved state",
    setUp: async (object, request) => {
      await syncReady(object, request);
      await worker.call(object, "loseCopy").catch(() => undefined);
      return NO_HOLD;
    },
  },
  {
    name: "a first sync whose first alarm runs and has not started the sync",
    setUp: async (object, request) => {
      await worker.call(object, "holdAlarms");
      await worker.call(object, "sync", request);
      await answered(
        "the alarm of the first slice",
        worker.call(object, "alarmHeld"),
      );
      return () =>
        void worker.call(object, "releaseAlarms").catch(() => undefined);
    },
  },
  {
    name: "a first sync between two slices",
    setUp: async (object, request) => {
      await worker.call(object, "sliceAt", {
        requests: 2,
        rows: Number.MAX_SAFE_INTEGER,
        wallMs: 60_000,
        slicesWithoutProgress: 3,
      });
      await worker.call(object, "holdAlarms");
      await worker.call(object, "sync", request);
      await answered(
        "the alarm of the first slice",
        worker.call(object, "alarmHeld"),
      );
      await worker.call(object, "passAlarm");
      await answered(
        "the alarm of the second slice",
        worker.call(object, "alarmHeld"),
      );
      return () =>
        void worker.call(object, "releaseAlarms").catch(() => undefined);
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

const CONFIRM_STARTS: readonly StartState[] = [
  {
    name: "a first sync held at its first wait for the confirm",
    setUp: async (object, request) => {
      await worker.call(object, "writeEachCommit");
      return holdConfirm(object, request);
    },
  },
  {
    name: "a later sync held at its first wait for the confirm",
    setUp: async (object, request) => {
      await syncReady(object, request);
      await worker.call(object, "restart").catch(() => undefined);
      await worker.call(object, "writeEachCommit");
      return holdConfirm(object, request);
    },
  },
];

const callOf = (object: string, call: Call, request: SyncRequest) =>
  call === "query"
    ? worker.call(object, "query", QUERY)
    : call === "sync"
      ? worker.call(object, "sync", request)
      : worker.call(object, "erase");

async function inOwnTurns(
  object: string,
  sequence: readonly Call[],
  request: SyncRequest,
): Promise<CallRecord[]> {
  const records: CallRecord[] = [];
  for (const [index, call] of sequence.entries())
    try {
      const lastCall = index === sequence.length - 1;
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
              ...(lastCall && {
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
  readonly diagnostic?: {
    readonly code: string;
    readonly replica?: ReplicaStatus;
  };
}

const isReadAnswer = ({ ok, diagnostic }: ReadAnswer) =>
  ok ||
  (diagnostic?.code === "source-unavailable" &&
    diagnostic.replica !== undefined &&
    (diagnostic.replica.state === "never-synced" ||
      diagnostic.replica.copy === null));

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

async function stoppedSince(
  object: string,
  incarnation: unknown,
): Promise<boolean> {
  return vi
    .waitFor(
      async () => {
        const now = await worker
          .call(object, "incarnation")
          .catch(() => incarnation);
        if (now === incarnation) throw new Error(`${object} did not stop`);
      },
      { timeout: END_LIMIT_MS, interval: 50 },
    )
    .then(
      () => true,
      () => false,
    );
}

async function settledProbe(object: string): Promise<LifecycleProbe> {
  let probe = await worker.call<LifecycleProbe>(object, "lifecycleProbe");
  await vi
    .waitFor(
      async () => {
        probe = await worker.call<LifecycleProbe>(object, "lifecycleProbe");
        if (probe.alarmRuns !== 0)
          throw new Error(`${object} runs an alarm: ${JSON.stringify(probe)}`);
      },
      { timeout: ANSWER_LIMIT_MS, interval: 100 },
    )
    .catch(() => undefined);
  return probe;
}

async function checkEnd(
  violations: Violations,
  request: SyncRequest,
  { syncAsked, erased }: { syncAsked: boolean; erased: boolean },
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
  const { answersWithSourceOpen } = await settledProbe(object);
  violations.hold(INVARIANT.sourceCloses, answersWithSourceOpen.length === 0, {
    answersWithSourceOpen,
  });
  violations.hold(
    INVARIANT.syncRuns,
    !syncAsked || end.state !== "never-synced",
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

function checkRecord(
  violations: Violations,
  record: CallRecord,
  { before, after }: { before: readonly Call[]; after: readonly Call[] },
): void {
  if ("error" in record) {
    violations.hold(
      record.call === "erase" ? INVARIANT.eraseAnswers : INVARIANT.answers,
      false,
      record.error,
    );
    return;
  }
  switch (record.call) {
    case "erase":
      violations.hold(
        INVARIANT.erased,
        record.copyRows === 0 &&
          (after.includes("sync") ||
            record.status === undefined ||
            record.status.state === "never-synced"),
        record,
      );
      return;
    case "query": {
      const answer = JSON.parse(String(record.answer)) as ReadAnswer;
      violations.hold(INVARIANT.answers, isReadAnswer(answer), answer);
      violations.hold(
        INVARIANT.noErasedRows,
        !(answer.ok && erasedBefore(before)),
        answer,
      );
      return;
    }
    case "sync":
      return;
  }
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
  const request = requestWithOwnKey();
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
  for (const [index, record] of records.entries())
    checkRecord(violations, record, {
      before: sequence.slice(0, index),
      after: sequence.slice(index + 1),
    });
  await checkEnd(violations, request, {
    syncAsked: sequence.lastIndexOf("sync") > sequence.lastIndexOf("erase"),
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

const CASES = MODES.flatMap((mode) =>
  SEQUENCES.map((sequence) => ({ mode, sequence })),
);

describe("the lifecycle of the Replica under each order of calls", () => {
  test.each(START_STATES)(
    `each sequence of up to three calls from query, sync and erase, in one turn and in turns of their own (${CASES.length} sequences), from the start state: $name`,
    async (start) => {
      expect(
        await inPool(CASES, ({ mode, sequence }) =>
          runSequence(start, mode, sequence),
        ),
      ).toEqual([]);
    },
  );

  const STOPS: readonly {
    readonly start: string;
    readonly erase: boolean;
    readonly effects: readonly StopPoint["effect"][];
  }[] = [
    { start: "ready", erase: true, effects: ["close-source", "delete-all"] },
    {
      start: "a later sync held",
      erase: true,
      effects: ["stop-sync", "delete-all"],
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
    {
      start: "a first sync between two slices",
      erase: false,
      effects: ["open-slice", "set-alarm"],
    },
    {
      start: "a first sync held at its first wait for the confirm",
      erase: false,
      effects: ["confirm"],
    },
    {
      start: "a later sync held at its first wait for the confirm",
      erase: false,
      effects: ["confirm"],
    },
  ];
  const STOP_CASES = STOPS.flatMap(({ start, erase, effects }) =>
    effects.flatMap((effect) =>
      (["before", "after"] as const).map((when) => ({
        start: [...START_STATES, ...CONFIRM_STARTS].find(
          ({ name }) => name === start,
        )!,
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
        const request = requestWithOwnKey();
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
        violations.hold(
          "the object stopped",
          await stoppedSince(object, incarnation),
        );
        const stopped = await waitForEnd(worker, object, END_LIMIT_MS);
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
          syncAsked: false,
          erased: true,
        });
        return violations.found;
      }),
    ).toEqual([]);
  });
});
