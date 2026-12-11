import { it } from "@effect/vitest";
import { Effect, FileSystem, Layer } from "effect";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { requestUrl } from "obsidian";
import { afterAll, assert, beforeEach, describe, expect, vi } from "vitest";

import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import type { HttpPortSend } from "@zotlit/plugin-kernel/worker/http-port.ts";
import { SearchTokenizer } from "@zotlit/plugin-services/desktop/search-tokenizer/service.ts";
import { ReplicaRoot } from "@zotlit/plugin-services/obsidian/library-source/service.ts";
import { ResourcePackPlatform } from "@zotlit/plugin-services/obsidian/managed-binary/pack-platform.ts";
import { sqliteEngine } from "@zotlit/search-tokenizer/libraries.ts";
import { fakeRequestUrl } from "@zotlit/web-library/fake-zotero-api";
import type { WebApiFetch } from "@zotlit/web-library/fake-zotero-api";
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

vi.mock("obsidian", async (load) => ({
  ...(await load<typeof import("obsidian")>()),
  requestUrl: vi.fn(),
}));
vi.mock("virtual:zotero-reads-worker", () => ({ default: () => "AwA=" }));
vi.mock("virtual:zotero-reads-web-worker", () => ({ default: () => "AwA=" }));
vi.mock("virtual:floor-piece", () => ({ default: () => "AwA=" }));

const folders = mkdtempSync(join(tmpdir(), "zotlit-host-transport-"));
afterAll(() => rmSync(folders, { recursive: true, force: true }));

beforeEach(() => () => vi.unstubAllGlobals());

const send: HttpPortSend = requestUrl;

const queryJobs = stubService<QueryJobRunner>("QueryJobRunner", {});

const HOSTS = [
  {
    host: "desktop",
    root: layerDesktopReplicaRoot,
    serve: serveZoteroReadsReplica,
    requests: { GET: 21 },
  },
  {
    host: "Mobile",
    root: layerWebReplicaRoot,
    serve: serveZoteroReadsWeb,
    requests: { GET: 21 },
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
        readWasm: () =>
          Effect.succeed({
            kind: "ready",
            wasm: new Uint8Array(readFileSync(sqliteEngine())),
            tokenizerVersion: 1,
          }),
        start: (engine, options) =>
          webWorker.start(engine, { ...options, storage: "memory" }),
      });
    }),
  ).pipe(Layer.provide(layerZoteroReadsWebWorker)),
  Layer.mock(ResourcePackPlatform)({}),
  FileSystem.layerNoop({}),
);

describe.each(HOSTS)("the $host host", ({ root, serve, requests }) => {
  it.effect(
    "sends the Web API requests of its sync through Obsidian's requestUrl, as many as its budget, and none through fetch",
    () =>
      Effect.gen(function* () {
        const seeded = seededApi(SEED, { userID: 42, username: "reader" });
        vi.mocked(send).mockImplementation(fakeRequestUrl(seeded.api));
        const fetched: string[] = [];
        vi.stubGlobal("fetch", (url: URL, init: Parameters<WebApiFetch>[1]) => {
          fetched.push(url.pathname);
          return seeded.fetch(url, init);
        });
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
        yield* started.client.Refresh();
        const status = yield* started.client.SyncStatus();
        expect(status.problem).toBeNull();
        expect(
          byMethod(
            vi
              .mocked(send)
              .mock.calls.map(([request]) =>
                typeof request === "string" ? "GET" : (request.method ?? "GET"),
              ),
          ),
        ).toEqual(requests);
        expect(
          byMethod(seeded.api.requests.map((request) => request.method)),
        ).toEqual(requests);
        expect(fetched).toEqual([]);
      }).pipe(
        Effect.provide(root.pipe(Layer.provide(hostServices))),
        Effect.scoped,
      ),
    30_000,
  );
});
