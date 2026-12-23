import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Request } from "miniflare";
import { fetch, Miniflare, Response } from "miniflare";

import type { CliAnswer, CostedAnswer } from "#interface.ts";
import type { WorkerBundle } from "#scripts/bundle.ts";
import { bundleWorker, COMPATIBILITY } from "#scripts/bundle.ts";

let bundle: Promise<WorkerBundle> | undefined;

export const testBundle = () =>
  (bundle ??= bundleWorker(join(import.meta.dirname, "worker.ts")));

export const textOf = (answer: CliAnswer | CostedAnswer): CliAnswer =>
  typeof answer === "string" ? answer : answer.answer;

export interface ReplicaWorker extends AsyncDisposable {
  call<T = unknown>(object: string, method: string, ...args: unknown[]): Promise<T>;
  read(object: string, method: string, ...args: unknown[]): Promise<string>;
  readonly logs: string[];
  readonly answers: string[];
  restart(): Promise<void>;
  readonly productionStatus: () => Promise<number>;
  readonly inspectorPort?: number;
  holdKey(apiKey: string): {
    readonly held: Promise<void>;
    readonly release: () => void;
  };
  stallBody(
    apiKey: string,
    match: (url: URL) => boolean,
  ): {
    readonly held: Promise<void>;
    readonly release: () => void;
  };
  answerKey(
    apiKey: string,
    answer: { readonly status: number; readonly headers?: Record<string, string> },
  ): () => void;
}

export async function startReplicaWorker({
  api,
  persist,
  inspectorPort,
}: {
  api: string;
  persist?: string;
  inspectorPort?: number;
}): Promise<ReplicaWorker> {
  await using stack = new AsyncDisposableStack();
  const persistPath =
    persist ??
    stack.use(mkdtempDisposableSync(join(tmpdir(), "cloud-replica-"))).path;
  const allowed = new URL(api).origin;
  const { mainModule, modules } = await testBundle();
  const logs: string[] = [];
  const answers: string[] = [];
  const holds = new Map<
    string,
    {
      readonly reached: PromiseWithResolvers<void>;
      readonly gate: PromiseWithResolvers<void>;
    }
  >();
  const stalls = new Map<
    string,
    {
      readonly match: (url: URL) => boolean;
      readonly reached: PromiseWithResolvers<void>;
      readonly gate: PromiseWithResolvers<void>;
    }
  >();
  const keyAnswers = new Map<
    string,
    { readonly status: number; readonly headers?: Record<string, string> }
  >();
  const stalled = async (response: Response, gate: Promise<void>) => {
    const bytes = new Uint8Array(await response.arrayBuffer());
    const half = Math.floor(bytes.length / 2);
    const headers = [...response.headers].filter(
      ([name]) => name !== "content-length" && name !== "content-encoding",
    );
    return new Response(
      new ReadableStream<Uint8Array>({
        async start(controller) {
          controller.enqueue(bytes.slice(0, half));
          await gate;
          controller.error(new Error("The test stopped this body"));
        },
      }),
      { status: response.status, headers },
    );
  };
  const start = async () => {
    const miniflare = new Miniflare({
      workers: [
        {
          config: {
            name: "replica",
            manifest: { mainModule, modules },
            ...COMPATIBILITY,
            env: {
              ZOTERO_API_BASE_URL: { type: "text", value: api },
              REPLICA: {
                type: "durable-object",
                worker: "replica",
                exportName: "TestReplica",
              },
            },
            exports: {
              TestReplica: { type: "durable-object", storage: "sqlite" },
            },
          },
          dev: {
            outboundService: {
              type: "fetcher",
              handler: async (request: Request) => {
                const hold = holds.get(
                  request.headers.get("zotero-api-key") ?? "",
                );
                if (hold !== undefined) {
                  hold.reached.resolve();
                  await hold.gate.promise;
                }
                const fixed = keyAnswers.get(
                  request.headers.get("zotero-api-key") ?? "",
                );
                if (fixed !== undefined)
                  return new Response("", {
                    status: fixed.status,
                    headers: { "Zotero-API-Version": "3", ...fixed.headers },
                  });
                const url = new URL(request.url);
                if (url.origin !== allowed)
                  return new Response(
                    `The test Worker may not fetch ${request.url}`,
                    { status: 599 },
                  );
                const response = await fetch(request.url, {
                  method: request.method,
                  headers: request.headers,
                });
                const stall = stalls.get(
                  request.headers.get("zotero-api-key") ?? "",
                );
                if (stall === undefined || !stall.match(url)) return response;
                stall.reached.resolve();
                return stalled(response, stall.gate.promise);
              },
            },
          },
        },
      ],
      resourcePersistencePath: persistPath,
      ...(inspectorPort !== undefined && { inspectorPort }),
      handleStructuredLogs: ({ message }) => {
        logs.push(message);
      },
    });
    await miniflare.ready;
    return miniflare;
  };
  let miniflare = await start();
  stack.defer(() => miniflare.dispose());
  const call = async <T>(object: string, method: string, ...args: unknown[]) => {
    const response = await miniflare.dispatchFetch("http://replica/rpc", {
      method: "POST",
      body: JSON.stringify({ object, method, args }),
    });
    const text = await response.text();
    answers.push(text);
    const answer = JSON.parse(text) as { value?: T; error?: string };
    if (answer.error !== undefined) throw new Error(answer.error);
    return answer.value as T;
  };
  const owned = stack.move();
  return {
    logs,
    answers,
    inspectorPort,
    call,
    async read(object, method, ...args) {
      return textOf(await call(object, method, ...args));
    },
    async restart() {
      await miniflare.dispose();
      miniflare = await start();
    },
    holdKey(apiKey) {
      const hold = {
        reached: Promise.withResolvers<void>(),
        gate: Promise.withResolvers<void>(),
      };
      holds.set(apiKey, hold);
      return {
        held: hold.reached.promise,
        release: () => {
          holds.delete(apiKey);
          hold.gate.resolve();
        },
      };
    },
    stallBody(apiKey, match) {
      const stall = {
        match,
        reached: Promise.withResolvers<void>(),
        gate: Promise.withResolvers<void>(),
      };
      stalls.set(apiKey, stall);
      return {
        held: stall.reached.promise,
        release: () => {
          stalls.delete(apiKey);
          stall.gate.resolve();
        },
      };
    },
    answerKey(apiKey, answer) {
      keyAnswers.set(apiKey, answer);
      return () => keyAnswers.delete(apiKey);
    },
    productionStatus: async () =>
      (await miniflare.dispatchFetch("http://replica/production")).status,
    [Symbol.asyncDispose]: () => owned.disposeAsync(),
  };
}
