import { it } from "@effect/vitest";
import { Effect, FileSystem, Layer } from "effect";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { requestUrl } from "obsidian";
import { afterAll, assert, beforeEach, describe, expect, vi } from "vitest";

import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import type { HttpPortSend } from "@zotlit/plugin-kernel/worker/http-port.ts";
import { SearchTokenizer } from "@zotlit/plugin-services/desktop/search-tokenizer/service.ts";
import { ReplicaRoot } from "@zotlit/plugin-services/obsidian/library-source/service.ts";
import { layerPackDevice } from "@zotlit/plugin-services/obsidian/managed-binary/__fixtures__.ts";
import { fakeRequestUrl } from "@zotlit/web-library/fake-zotero-api";
import type { WebApiFetch } from "@zotlit/web-library/fake-zotero-api";
import {
  countRequestsInWaits,
  rateLimitNextSync,
  withFakeTimers,
} from "@zotlit/zotero-reads/__fixtures__/rate-limited-sync.ts";
import { SEED } from "@zotlit/zotero-reads/__fixtures__/reads-seed.ts";
import {
  seededApi,
  webApiConfig,
} from "@zotlit/zotero-reads/__fixtures__/web-api.ts";
import { workerChannel } from "@zotlit/zotero-reads/__fixtures__/worker-channel.ts";
import { serveZoteroReadsReplica } from "@zotlit/zotero-reads/desktop/serve-replica.ts";
import type { QueryJobRunner } from "@zotlit/zotero-reads/worker/handlers.ts";
import { serveZoteroReadsWeb } from "@zotlit/zotero-reads/worker/serve-web.ts";

import { layerDesktopReplicaRoot } from "./library-source.ts";

import { layerWebReplicaRoot } from "#obsidian/zotero-reads/library-source-web.ts";
import {
  layerZoteroReadsWebWorker,
  ZoteroReadsWebWorker,
} from "#obsidian/zotero-reads/web-worker-client.ts";
import { floorWasm } from "#scripts/__fixtures__/floor-worker.ts";
import { engineDevice } from "#scripts/__fixtures__/pack-pins.ts";

vi.mock("obsidian", async (load) => ({
  ...(await load<typeof import("obsidian")>()),
  requestUrl: vi.fn(),
}));
vi.mock("virtual:zotero-reads-worker", () => ({
  default: { kind: "inline", text: "" },
}));
vi.mock("virtual:zotero-reads-web-worker", () => ({
  default: { kind: "inline", text: "" },
}));
vi.mock("virtual:floor-piece", () => ({ default: () => "AwA=" }));

const folders = mkdtempSync(join(tmpdir(), "zotlit-host-transport-"));
afterAll(() => rmSync(folders, { recursive: true, force: true }));

beforeEach(() => () => vi.unstubAllGlobals());

const send: HttpPortSend = requestUrl;
const decodeFetch = globalThis.fetch;

const queryJobs = stubService<QueryJobRunner>("QueryJobRunner", {});

const HOSTS = [
  {
    host: "desktop",
    root: layerDesktopReplicaRoot,
    serve: serveZoteroReadsReplica,
    requests: { GET: 21 },
    rateLimitedRequests: { GET: 22 },
  },
  {
    host: "Mobile",
    root: layerWebReplicaRoot,
    serve: serveZoteroReadsWeb,
    requests: { GET: 21 },
    rateLimitedRequests: { GET: 22 },
  },
] as const;

const byMethod = (methods: readonly string[]) =>
  Object.fromEntries(
    Map.groupBy(methods, (method) => method)
      .entries()
      .map(([method, sent]) => [method, sent.length]),
  );

const hostServices = Layer.mergeAll(
  Layer.succeed(
    ObsidianApp,
    stubService<ObsidianApp["Service"]>("ObsidianApp", {
      appId: "transport-vault",
      loadLocalStorage: () => null,
    }),
  ),
  Layer.succeed(
    SearchTokenizer,
    stubService<SearchTokenizer["Service"]>("SearchTokenizer", {
      library: Effect.succeed(null),
    }),
  ),
  Layer.effect(
    ZoteroReadsWebWorker,
    Effect.gen(function* () {
      const webWorker = yield* ZoteroReadsWebWorker;
      return ZoteroReadsWebWorker.of({
        start: (options) => webWorker.start({ ...options, storage: "memory" }),
      });
    }),
  ).pipe(
    Layer.provide(layerZoteroReadsWebWorker),
    Layer.provide(
      Layer.unwrap(
        Effect.map(
          Effect.promise(async () => engineDevice(await floorWasm())),
          (core) => layerPackDevice({ core }),
        ),
      ),
    ),
  ),
  layerPackDevice({}),
  FileSystem.layerNoop({}),
);

describe.each(HOSTS)(
  "the $host host",
  ({ root, serve, requests, rateLimitedRequests }) => {
    it.effect.each([
      { sync: "its sync", rateLimited: false, budget: requests },
      {
        sync: "a sync that the API slows down with Backoff and a 429",
        rateLimited: true,
        budget: rateLimitedRequests,
      },
    ])(
      "sends the Web API requests of $sync through Obsidian's requestUrl, as many as its budget, none in a wait, and none through fetch",
      ({ rateLimited, budget }) =>
        Effect.gen(function* () {
          const seeded = seededApi(SEED, { userID: 42, username: "reader" });
          if (rateLimited) rateLimitNextSync(seeded.api);
          const counted = countRequestsInWaits(fakeRequestUrl(seeded.api));
          vi.mocked(send).mockImplementation(counted.send);
          const fetched: string[] = [];
          vi.stubGlobal(
            "fetch",
            (url: URL | string, init: Parameters<WebApiFetch>[1]) => {
              if (typeof url === "string" && url.startsWith("data:"))
                return decodeFetch(url);
              fetched.push(String(url));
              return seeded.fetch(new URL(url), init);
            },
          );
          const channel = yield* workerChannel;
          serve(channel.scope, { queryJobs });
          vi.stubGlobal("Worker", function Worker() {
            return channel.spawn();
          });
          const replicaRoot = yield* ReplicaRoot;
          const started = yield* replicaRoot.startWeb(
            webApiConfig(seeded.key, {
              poolDirectory: mkdtempSync(join(folders, "vault-")),
            }),
          );
          assert(started.kind === "ready");
          yield* rateLimited
            ? withFakeTimers(started.client.Refresh())
            : started.client.Refresh();
          const status = yield* started.client.SyncStatus();
          expect(status.problem).toBeNull();
          expect(
            byMethod(
              vi
                .mocked(send)
                .mock.calls.map(([request]) =>
                  typeof request === "string"
                    ? "GET"
                    : (request.method ?? "GET"),
                ),
            ),
          ).toEqual(budget);
          expect(
            byMethod(seeded.api.requests.map((request) => request.method)),
          ).toEqual(budget);
          expect(counted.inWaits()).toBe(0);
          expect(fetched).toEqual([]);
        }).pipe(
          Effect.provide(root.pipe(Layer.provide(hostServices))),
          Effect.scoped,
        ),
      30_000,
    );
  },
);
