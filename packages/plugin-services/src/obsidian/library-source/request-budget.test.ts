import type {} from "#__fixtures__/request-budget-reporter.ts";
import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "vitest";
import { afterAll, vi } from "vitest";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import type { HttpPortSend } from "@zotlit/plugin-kernel/worker/http-port.ts";
import { sqliteEngine } from "@zotlit/search-tokenizer/libraries.ts";
import {
  crossOriginFetch,
  fakeRequestUrl,
  FakeZoteroApi,
} from "@zotlit/web-library/fake-zotero-api";
import {
  newApiKey,
  READ_ALL_ACCESS,
} from "@zotlit/web-library/fake-zotero-api/scenario";
import { workloadController } from "@zotlit/web-library/fake-zotero-api/workload-cases";
import { WORKLOAD_USER } from "@zotlit/web-library/fake-zotero-api/workload-server";
import type { MemoryWebSocket } from "@zotlit/zotero-api/memory-socket";
import { memoryStreamServer } from "@zotlit/zotero-api/memory-socket";
import { webApiConfig } from "@zotlit/zotero-reads/__fixtures__/web-api.ts";
import { workerChannel } from "@zotlit/zotero-reads/__fixtures__/worker-channel.ts";
import {
  startReplicaWorker,
  startWebWorker,
} from "@zotlit/zotero-reads/client/web-worker.ts";
import { serveZoteroReadsReplica } from "@zotlit/zotero-reads/desktop/serve-replica.ts";
import type { QueryJobRunner } from "@zotlit/zotero-reads/worker/handlers.ts";
import { serveZoteroReadsWeb } from "@zotlit/zotero-reads/worker/serve-web.ts";

import type { BudgetRow, Quantity } from "./request-budget.ts";
import { REQUEST_BUDGET } from "./request-budget.ts";

import {
  KEY,
  offline,
  refreshesOf,
  serviceOf,
  settle,
  setup,
  streamFrame,
  subscribeStream,
  SYNCED,
} from "#__fixtures__/library-source.ts";

const BUDGET_FILE =
  "packages/plugin-services/src/obsidian/library-source/request-budget.ts";
const measured = new Map<Quantity, number>();

const meetsBudget = (
  { task }: TestContext,
  quantity: Quantity,
  value: number,
) => {
  measured.set(quantity, value);
  task.meta.requestBudget = [
    ...(task.meta.requestBudget ?? []),
    [quantity, value],
  ];
  const row: BudgetRow | undefined = REQUEST_BUDGET[quantity];
  if (row === undefined)
    throw new Error(
      `${BUDGET_FILE} has no row "${quantity}". Add the row with the budget ${value}`,
    );
  expect
    .soft(
      value,
      `Request budget: "${quantity}" measured ${value}, budget ${row.budget}. If this change must move this number, set the budget of this row in ${BUDGET_FILE} to ${value} and give the reason in the pull request. If not, find the change that moved it`,
    )
    .toBe(row.budget);
};

const WORKLOAD = "small@2#1/scattered-edits";
const SYNCS = ["first sync", "changed sync", "no-change sync"] as const;
const preflightedFetch = (api: FakeZoteroApi) => {
  const send = crossOriginFetch((url, init) =>
    api.handle(new Request(url, init)),
  );
  return async (input: string | URL, init: RequestInit) => {
    await api.handle(
      new Request(input, {
        method: "OPTIONS",
        headers: { Origin: "app://obsidian.md" },
      }),
    );
    return send(new URL(input), init as Parameters<typeof send>[1]);
  };
};

const countedSend = (api: FakeZoteroApi) => {
  const send = fakeRequestUrl(api);
  let inFlight = 0;
  let mostInFlight = 0;
  const counted: HttpPortSend = async (request) => {
    inFlight++;
    mostInFlight = Math.max(mostInFlight, inFlight);
    try {
      await new Promise((resolve) => setImmediate(resolve));
      return await send(request);
    } finally {
      inFlight--;
    }
  };
  return { send: counted, mostInFlight: () => mostInFlight };
};

const startHost = (
  host: "desktop" | "Mobile",
  send: HttpPortSend,
  key: string,
) =>
  Effect.gen(function* () {
    const channel = yield* workerChannel;
    const options = {
      queryJobs: stubService<QueryJobRunner>("QueryJobRunner", {}),
    };
    const shared = {
      config: webApiConfig(key),
      spawn: channel.spawn,
      send,
      budgetBytes: 64 * 1024 ** 2,
    };
    if (host === "desktop") {
      serveZoteroReadsReplica(channel.scope, options);
      const folder = yield* Effect.acquireRelease(
        Effect.sync(() =>
          mkdtempSync(join(tmpdir(), "zotlit-request-budget-")),
        ),
        (made) =>
          Effect.sync(() => rmSync(made, { recursive: true, force: true })),
      );
      return yield* startReplicaWorker("/* worker */", {
        ...shared,
        replicaFolder: folder,
        searchTokenizer: null,
      });
    }
    serveZoteroReadsWeb(channel.scope, options);
    return yield* startWebWorker(
      {
        code: {
          source: new Blob(["/* worker */"]),
          floor: new Blob(["/* floor */"]),
        },
        wasm: new Uint8Array(readFileSync(sqliteEngine())),
        tokenizerVersion: 1,
      },
      { ...shared, storage: "memory" },
    );
  });

for (const host of ["desktop", "Mobile"] as const)
  it.effect(
    `counts the requests of the ${host} Worker root in three syncs of ${WORKLOAD}`,
    (context) =>
      Effect.gen(function* () {
        const api = new FakeZoteroApi(WORKLOAD_USER);
        const key = newApiKey();
        api.addKey(key, READ_ALL_ACCESS);
        const workload = workloadController(api);
        workload.serve(WORKLOAD);
        vi.stubGlobal("fetch", preflightedFetch(api));
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => vi.unstubAllGlobals()),
        );
        const sent = countedSend(api);
        const reads = yield* startHost(host, sent.send, key);
        for (const sync of SYNCS) {
          if (sync === "changed sync") workload.advance(WORKLOAD);
          api.clearRequests();
          yield* reads.Refresh();
          for (const method of ["GET", "OPTIONS"] as const)
            meetsBudget(
              context,
              `${host}, ${sync}, ${method}`,
              api.requests.filter((request) => request.method === method)
                .length,
            );
          meetsBudget(
            context,
            `${host}, ${sync}, other methods`,
            api.requests.filter(
              (request) =>
                request.method !== "GET" && request.method !== "OPTIONS",
            ).length,
          );
        }
        meetsBudget(
          context,
          `${host}, requests in flight at most`,
          sent.mostInFlight(),
        );
      }).pipe(Effect.scoped),
    60_000,
  );

interface Scenario {
  readonly stream: boolean;
  readonly idle?: boolean;
  readonly fails?: boolean;
  readonly step: "10 seconds" | "1 minute";
  readonly socket?: (socket: MemoryWebSocket) => Effect.Effect<void>;
  readonly minute?: (socket: MemoryWebSocket, minute: number) => void;
  readonly commands?: boolean;
}

const changeEachTenMinutes = () => {
  let version = 100;
  return (socket: MemoryWebSocket, minute: number) => {
    if (minute % 10 === 5)
      socket.receive(
        streamFrame("topicUpdated", { topic: "/users/42", version: version++ }),
      );
  };
};

const SCENARIOS: Readonly<Record<string, () => Scenario>> = {
  "quiet stream": () => ({ stream: true, step: "1 minute" }),
  "stream reports the committed version each 10 minutes": () => ({
    stream: true,
    step: "1 minute",
    minute: (socket, minute) => {
      if (minute % 10 === 5)
        socket.receive(
          streamFrame("topicUpdated", {
            topic: "/users/42",
            version: SYNCED.libraries[0]!.committedVersion,
          }),
        );
    },
  }),
  "no stream": () => ({ stream: false, step: "1 minute" }),
  "no stream, each sync fails": () => ({
    stream: false,
    fails: true,
    step: "1 minute",
  }),
  "stream refuses the key, each sync fails": () => ({
    stream: true,
    fails: true,
    step: "1 minute",
    socket: (socket) =>
      Effect.gen(function* () {
        socket.receive(streamFrame("connected", { retry: 10_000 }));
        yield* socket.nextSent;
        socket.close(4403);
      }),
  }),
  "change each 10 minutes, each sync fails": () => ({
    stream: true,
    fails: true,
    step: "1 minute",
    minute: changeEachTenMinutes(),
  }),
  "stream closes 60 s after each subscription": () => ({
    stream: true,
    step: "10 seconds",
    commands: true,
    socket: (socket) =>
      Effect.gen(function* () {
        yield* subscribeStream(socket, KEY);
        yield* Effect.sleep("60 seconds");
        socket.close(1006);
      }),
  }),
  "inactive user": () => ({
    stream: true,
    idle: true,
    step: "1 minute",
    minute: changeEachTenMinutes(),
  }),
};

for (const [name, make] of Object.entries(SCENARIOS))
  it.effect(
    `counts the syncs and the stream connections in 2 and 6 hours: ${name}`,
    (context) =>
      Effect.gen(function* () {
        const scenario = make();
        const server = yield* memoryStreamServer;
        const built = yield* setup({
          source: "web-api",
          key: KEY,
          ...(scenario.stream && {
            urlOverride: false,
            webSocket: server.open,
          }),
          ...(scenario.idle && { idle: true }),
        });
        if (scenario.fails) built.behaviour.refresh = offline;
        const answer = scenario.socket;
        if (answer)
          yield* Effect.forever(
            Effect.flatMap(server.nextSocket, (socket) =>
              Effect.forkScoped(answer(socket), { startImmediately: true }),
            ),
          ).pipe(Effect.forkScoped({ startImmediately: true }));
        yield* serviceOf(built);
        let subscribed: MemoryWebSocket | null = null;
        if (scenario.stream && !answer) {
          subscribed = yield* server.nextSocket;
          yield* subscribeStream(subscribed, KEY);
        }
        const perMinute = scenario.step === "1 minute" ? 1 : 6;
        for (let step = 0; step < 6 * 60 * perMinute; step++) {
          if (scenario.minute && subscribed && step % perMinute === 0)
            scenario.minute(subscribed, step / perMinute);
          yield* TestClock.adjust(scenario.step);
          yield* settle;
          const hours = (step + 1) / (60 * perMinute);
          if (hours !== 2 && hours !== 6) continue;
          const at = `${name}, ${hours} h`;
          meetsBudget(
            context,
            `${at}, syncs` as Quantity,
            refreshesOf(built.workers[0]!),
          );
          if (scenario.stream)
            meetsBudget(
              context,
              `${at}, connections` as Quantity,
              server.sockets.length,
            );
          if (scenario.commands)
            meetsBudget(
              context,
              `${at}, commands on one connection at most` as Quantity,
              Math.max(...server.sockets.map((socket) => socket.sent.length)),
            );
        }
      }).pipe(Effect.scoped),
    60_000,
  );

afterAll(() => {
  expect(
    Object.keys(REQUEST_BUDGET).filter(
      (quantity) => !measured.has(quantity as Quantity),
    ),
    `Each row of ${BUDGET_FILE} names a quantity that this gate measures; remove a row that it does not measure`,
  ).toEqual([]);
});
