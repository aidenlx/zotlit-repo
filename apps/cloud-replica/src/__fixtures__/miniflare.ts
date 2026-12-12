import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Request } from "miniflare";
import { fetch, Miniflare, Response } from "miniflare";

import type { WorkerBundle } from "#scripts/bundle.ts";
import { bundleWorker, COMPATIBILITY } from "#scripts/bundle.ts";

let bundle: Promise<WorkerBundle> | undefined;

export const testBundle = () =>
  (bundle ??= bundleWorker(join(import.meta.dirname, "worker.ts")));

export interface ReplicaWorker extends AsyncDisposable {
  call<T = unknown>(object: string, method: string, ...args: unknown[]): Promise<T>;
  readonly logs: string[];
  readonly answers: string[];
  restart(): Promise<void>;
  readonly productionStatus: () => Promise<number>;
  readonly inspectorPort?: number;
  holdKey(
    apiKey: string,
    passFirst?: number,
  ): {
    readonly held: Promise<void>;
    readonly release: () => void;
  };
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
      readonly passFirst: number;
      seen: number;
      readonly reached: PromiseWithResolvers<void>;
      readonly gate: PromiseWithResolvers<void>;
    }
  >();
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
                if (hold !== undefined && hold.seen++ >= hold.passFirst) {
                  hold.reached.resolve();
                  await hold.gate.promise;
                }
                return new URL(request.url).origin === allowed
                  ? fetch(request.url, {
                      method: request.method,
                      headers: request.headers,
                    })
                  : new Response(
                      `The test Worker may not fetch ${request.url}`,
                      { status: 599 },
                    );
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
  const owned = stack.move();
  return {
    logs,
    answers,
    inspectorPort,
    async call<T>(object: string, method: string, ...args: unknown[]) {
      const response = await miniflare.dispatchFetch("http://replica/rpc", {
        method: "POST",
        body: JSON.stringify({ object, method, args }),
      });
      const text = await response.text();
      answers.push(text);
      const answer = JSON.parse(text) as { value?: T; error?: string };
      if (answer.error !== undefined) throw new Error(answer.error);
      return answer.value as T;
    },
    async restart() {
      await miniflare.dispose();
      miniflare = await start();
    },
    holdKey(apiKey, passFirst = 0) {
      const hold = {
        passFirst,
        seen: 0,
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
    productionStatus: async () =>
      (await miniflare.dispatchFetch("http://replica/production")).status,
    [Symbol.asyncDispose]: () => owned.disposeAsync(),
  };
}
