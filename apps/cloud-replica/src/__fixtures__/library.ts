import { Context, Effect, Exit, Layer, Redacted, Scope } from "effect";
import { FetchHttpClient } from "effect/http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { hostLibrary } from "@zotlit/search-tokenizer/libraries.ts";
import { MAX_OBJECTS_PER_REQUEST } from "@zotlit/web-library";
import type { WorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";
import { WORKLOAD_CONTROL_PREFIX } from "@zotlit/web-library/fake-zotero-api/workload-server";
import { nodeReplicaDriver } from "@zotlit/zotero-reads/desktop/replica-driver-node.ts";
import { Connection } from "@zotlit/zotero-reads/worker/connection.ts";
import { layerWebApiSource } from "@zotlit/zotero-reads/worker/web-api-source.ts";

import { answerCli } from "#answer.ts";
import type { CliArguments, ReplicaStatus, SyncRequest } from "#interface.ts";
import { BUDGET_BYTES } from "#limits.ts";
import { buildFacts } from "#scripts/bundle.ts";
import type { ReplicaWorker } from "./miniflare.ts";
import { searchStatement } from "./search.ts";

export interface ServedCase extends SyncRequest {
  readonly baseUrl: string;
}

export async function serveCase(
  server: WorkloadServer,
  name: string,
): Promise<ServedCase> {
  const response = await fetch(
    `${server.url}${WORKLOAD_CONTROL_PREFIX}/serve?case=${encodeURIComponent(name)}`,
  );
  const { apiKey, userID, baseUrl } = (await response.json()) as ServedCase;
  return { apiKey, userID, baseUrl };
}

export async function advanceCase(
  server: WorkloadServer,
  name: string,
): Promise<void> {
  const response = await fetch(
    `${server.url}${WORKLOAD_CONTROL_PREFIX}/advance?case=${encodeURIComponent(name)}`,
  );
  if (!response.ok) throw new Error(await response.text());
}

export async function syncToEnd(
  worker: ReplicaWorker,
  object: string,
  request: SyncRequest,
): Promise<ReplicaStatus> {
  await worker.call(object, "sync", request);
  return waitForEnd(worker, object);
}

export async function waitForEnd(
  worker: ReplicaWorker,
  object: string,
): Promise<ReplicaStatus> {
  for (;;) {
    const status = await worker.call<ReplicaStatus>(object, "status");
    if (status.state !== "syncing") return status;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

const tokenizer = hostLibrary();

export async function nodeCopy({ apiKey, userID, baseUrl }: ServedCase) {
  const scope = Scope.makeUnsafe();
  const layer = layerWebApiSource({
    driver: Effect.succeed(
      nodeReplicaDriver(mkdtempSync(join(tmpdir(), "cloud-replica-node-")), {
        searchTokenizer:
          tokenizer === null
            ? null
            : { library: tokenizer, version: buildFacts().tokenizerVersion },
      }),
    ),
    initial: {
      source: "web-api",
      apiKey: Redacted.make(apiKey),
      baseUrl,
      poolDirectory: "/replica",
      consentedUserID: userID,
      logLevel: null,
    },
    objectsPerRequest: MAX_OBJECTS_PER_REQUEST,
    budgetBytes: BUDGET_BYTES,
    syncOnOpen: false,
  }).pipe(Layer.provide(FetchHttpClient.layer));
  const connection = Context.get(
    await Effect.runPromise(Layer.buildWithScope(layer, scope)),
    Connection,
  );
  const source = {
    connection,
    budgetBytes: BUDGET_BYTES,
    pluginVersion: buildFacts().pluginVersion,
  };
  return {
    sync: () => Effect.runPromise(connection.refresh),
    query: (args: CliArguments) =>
      Effect.runPromise(answerCli.query(args, source)),
    values: (args: CliArguments) =>
      Effect.runPromise(answerCli.values(args, source)),
    schema: (args: CliArguments) =>
      Effect.runPromise(answerCli.schema(args, source)),
    search: (match: string) =>
      tokenizer === null
        ? Promise.resolve(null)
        : Effect.runPromise(
            Effect.scoped(
              Effect.map(connection.borrow, (db) =>
                db.all<{ key: string }>(searchStatement(match)).map(({ key }) => key),
              ),
            ),
          ),
    [Symbol.asyncDispose]: () =>
      Effect.runPromise(Scope.close(scope, Exit.void)),
  };
}
