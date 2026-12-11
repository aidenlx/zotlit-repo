import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Request } from "miniflare";
import { fetch, Miniflare, Response } from "miniflare";

import type { WorkerBundle } from "#scripts/bundle.ts";
import { bundleWorker } from "#scripts/bundle.ts";

/** The compatibility of the Worker script. `fetch_redirect_error` lets effect's fetch client send `redirect: "error"`. */
export const COMPATIBILITY = {
  compatibilityDate: "2026-12-01",
  compatibilityFlags: ["nodejs_compat", "fetch_redirect_error"],
};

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
}

export async function startReplicaWorker({
  api,
  persist = mkdtempSync(join(tmpdir(), "cloud-replica-")),
  inspectorPort,
}: {
  api: string;
  persist?: string;
  inspectorPort?: number;
}): Promise<ReplicaWorker> {
  const allowed = new URL(api).origin;
  const { mainModule, modules } = await testBundle();
  const logs: string[] = [];
  const answers: string[] = [];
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
              handler: (request: Request) =>
                new URL(request.url).origin === allowed
                  ? fetch(request.url, {
                      method: request.method,
                      headers: request.headers,
                    })
                  : new Response(
                      `The test Worker may not fetch ${request.url}`,
                      { status: 599 },
                    ),
            },
          },
        },
      ],
      resourcePersistencePath: persist,
      ...(inspectorPort !== undefined && { inspectorPort }),
      handleStructuredLogs: ({ message }) => {
        logs.push(message);
      },
    });
    await miniflare.ready;
    return miniflare;
  };
  let miniflare = await start();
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
    productionStatus: async () =>
      (await miniflare.dispatchFetch("http://replica/production")).status,
    async [Symbol.asyncDispose]() {
      await miniflare.dispose();
    },
  };
}
