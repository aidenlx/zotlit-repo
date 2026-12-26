import { Context, Effect, Exit, Layer, Redacted, Scope } from "effect";
import { FetchHttpClient } from "effect/http";
import { createHash } from "node:crypto";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";

import {
  QUERY_COMMAND,
  QUERY_GUIDE_COMMAND,
  QUERY_SCHEMA_COMMAND,
  QUERY_VALUES_COMMAND,
} from "@zotlit/query-views/worker/item-query/contract.ts";
import { PDF_READ_COMMAND } from "@zotlit/query-views/worker/pdf-read/contract.ts";
import { hostLibrary } from "@zotlit/search-tokenizer/libraries.ts";
import { MAX_OBJECTS_PER_REQUEST } from "@zotlit/web-library";
import type { WorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";
import { WORKLOAD_CONTROL_PREFIX } from "@zotlit/web-library/fake-zotero-api/workload-server";
import { nodeReplicaDriver } from "@zotlit/zotero-reads/desktop/replica-driver-node.ts";
import { Connection } from "@zotlit/zotero-reads/worker/connection.ts";
import { makeReadGate } from "@zotlit/zotero-reads/worker/read-gate.ts";
import { layerWebApiSource } from "@zotlit/zotero-reads/worker/web-api-source.ts";

import { answerCli } from "#answer.ts";
import type { CliArguments, ReplicaStatus, SyncRequest } from "#interface.ts";
import { BUDGET_BYTES } from "#limits.ts";
import { objectQueryStop, pause } from "#query-stop.ts";
import { recordReadCost } from "#read-cost.ts";
import { buildFacts } from "#scripts/bundle.ts";
import type { ReplicaWorker } from "./miniflare.ts";
import { searchStatement } from "./search.ts";

export const guideMethods = new Map<string, "query" | "values" | "schema" | "guide" | "read">([
  [QUERY_COMMAND, "query"],
  [QUERY_VALUES_COMMAND, "values"],
  [QUERY_SCHEMA_COMMAND, "schema"],
  [QUERY_GUIDE_COMMAND, "guide"],
  [PDF_READ_COMMAND, "read"],
]);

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

const SYNC_LIMIT_MS = 120_000;
const ANSWER_LIMIT_MS = 30_000;

export function answered<T>(
  label: string,
  call: Promise<T>,
  limitMs = ANSWER_LIMIT_MS,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    call,
    new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error(`${label} gave no answer in ${limitMs} ms`)),
        limitMs,
      );
    }),
  ]).finally(() => clearTimeout(timer));
}

export async function syncToEnd(
  worker: Pick<ReplicaWorker, "call">,
  object: string,
  request: SyncRequest,
): Promise<ReplicaStatus> {
  await worker.call(object, "sync", request);
  return waitForEnd(worker, object);
}

export async function waitForEnd(
  worker: Pick<ReplicaWorker, "call">,
  object: string,
  limitMs = SYNC_LIMIT_MS,
): Promise<ReplicaStatus> {
  return vi.waitFor(
    async () => {
      const status = await worker.call<ReplicaStatus>(object, "status");
      if (status.state === "syncing")
        throw new Error(
          `The sync of ${object} did not end in ${limitMs} ms. The last status: ${JSON.stringify(status)}`,
        );
      return status;
    },
    { timeout: limitMs, interval: 100 },
  );
}

const KEY_STARTS_THAT_FIT_INLINE = "23456789ABCDEFGHIJKLMNPQRSTUVWXYZ".split("");

export async function copyDigest(
  worker: ReplicaWorker,
  object: string,
  keyStarts: readonly string[] = KEY_STARTS_THAT_FIT_INLINE,
): Promise<{ readonly rows: number; readonly sha256: string }> {
  const hash = createHash("sha256");
  let rows = 0;
  for (const from of ["items", "attachments", "annotations"])
    for (const character of keyStarts) {
      const text = await worker.read(object, "query", {
        from,
        library: "all",
        filter: `key.startsWith("${character}")`,
        sort: "key",
        limit: "all",
      });
      const answer = JSON.parse(text) as { ok: boolean; rows?: unknown[] };
      if (!answer.ok || answer.rows === undefined)
        throw new Error(`The query of ${from} ${character} on ${object} failed: ${text}`);
      rows += answer.rows.length;
      hash.update(JSON.stringify(answer.rows));
    }
  return { rows, sha256: hash.digest("hex") };
}

const tokenizer = hostLibrary();

export async function nodeCopy({ apiKey, userID, baseUrl }: ServedCase) {
  await using stack = new AsyncDisposableStack();
  const folder = stack.use(
    mkdtempDisposableSync(join(tmpdir(), "cloud-replica-node-")),
  );
  const scope = Scope.makeUnsafe();
  stack.defer(() => Effect.runPromise(Scope.close(scope, Exit.void)));
  const layer = layerWebApiSource({
    driver: Effect.succeed(
      nodeReplicaDriver(folder.path, {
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
    pdfTexts: () => "none" as const,
    budgetBytes: BUDGET_BYTES,
    stop: () => objectQueryStop(() => false),
    pluginVersion: buildFacts().pluginVersion,
    cost: recordReadCost(() => 0),
  };
  const owned = stack.move();
  return {
    sync: () => Effect.runPromise(connection.refresh),
    query: (args: CliArguments) =>
      Effect.runPromise(answerCli.query(args, source)),
    searchWhileWriterWaits: (args: CliArguments) => {
      const gate = Effect.runSync(makeReadGate);
      const enter = gate.enter("worker-paced");
      const earlierReader = Scope.makeUnsafe();
      Effect.runSync(Scope.provide(enter, earlierReader));
      const sync = Effect.runPromise(gate.exclusive(Effect.void));
      const letWriterClose = Effect.andThen(
        Scope.close(earlierReader, Exit.void),
        pause,
      );
      const borrow = Effect.andThen(enter, connection.borrow).pipe(
        Effect.tap(() => letWriterClose),
      );
      const search = Effect.runPromise(
        answerCli.query(args, {
          ...source,
          connection: { ...connection, borrow },
        }),
      );
      return { search, sync };
    },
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
    [Symbol.asyncDispose]: () => owned.disposeAsync(),
  };
}
