import { it } from "@effect/vitest";
import {
  Context,
  Deferred,
  Effect,
  Fiber,
  FileSystem,
  Layer,
  Queue,
  Ref,
  Stream,
} from "effect";
import { RpcGroup, RpcServer, RpcWorker } from "effect/rpc";
import { TestClock } from "effect/testing";
import { join } from "node:path";
import { expect, vi } from "vitest";

import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { MemoryDeviceStorage } from "@zotlit/obsidian-kit/__fixtures__/obsidian-device-storage.ts";
import { testObsidianEnv } from "@zotlit/obsidian-kit/__fixtures__/obsidian-env.ts";
import { MemoryWorkspace } from "@zotlit/obsidian-kit/__fixtures__/obsidian-workspace.ts";
import { testPluginHost } from "@zotlit/obsidian-kit/__fixtures__/plugin-host.ts";
import { layerDeviceStorageFrom } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import { ObsidianEnv } from "@zotlit/obsidian-kit/obsidian-env.ts";
import {
  layerWorkspaceFrom,
  Workspace,
} from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { layerBuiltGraph } from "@zotlit/plugin-kernel/__fixtures__/graph-built.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import { SearchTokenizer } from "@zotlit/plugin-services/desktop/search-tokenizer/service.ts";
import { zoteroPrefFixture } from "@zotlit/plugin-services/desktop/zotero-pref/__fixtures__.ts";
import {
  layerPackDevice,
  packDevice,
} from "@zotlit/plugin-services/obsidian/managed-binary/__fixtures__.ts";
import { packFile } from "@zotlit/plugin-services/obsidian/managed-binary/__fixtures__.ts";
import { packNotice } from "@zotlit/plugin-services/obsidian/managed-binary/pack-notice.ts";
import { ResourcePackPlatform } from "@zotlit/plugin-services/obsidian/managed-binary/pack-platform.ts";
import { packStatusSentence } from "@zotlit/plugin-services/obsidian/managed-binary/pack-row.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import type {
  QueryJob,
  QueryTypedJob,
} from "@zotlit/query-views/worker/item-query/worker-protocol.ts";
import type { PackScript } from "@zotlit/resource-pack/script.ts";
import { sha256Hex } from "@zotlit/resource-pack/sha256.ts";
import type { PackBinaryStatus } from "@zotlit/resource-pack/status.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";
import { MY_LIBRARY_SCOPE } from "@zotlit/zotero-reads/contract/library-scope.ts";
import {
  WorkerInitSchema,
  ZoteroReads,
} from "@zotlit/zotero-reads/contract/rpc.ts";
import type { FileReadsConfig } from "@zotlit/zotero-reads/contract/rpc.ts";
import { launchWorker } from "@zotlit/zotero-reads/worker/worker-launch.ts";

import { workerClient } from "./worker-client.ts";

import { settingsOf } from "#obsidian/settings/__fixtures__.ts";

const dbPath = (dataDir: string) => join(dataDir, "zotero.sqlite");

const script = vi.hoisted((): { current: PackScript } => ({
  current: { kind: "inline", text: "" },
}));
vi.mock("virtual:zotero-reads-worker", () => ({
  get default() {
    return script.current;
  },
}));

const workerFixture = Effect.fn("workerFixture")(function* () {
  const spawned = yield* Queue.unbounded<StandInWorker>();
  const configured = yield* Queue.unbounded<FileReadsConfig>();
  const initial = yield* Queue.unbounded<
    FileReadsConfig & { readonly deferOpen: boolean }
  >();
  const refreshed = yield* Queue.unbounded<void>();
  const events: string[] = [];
  let configuring = 0;
  const holdConfigure = yield* Ref.make<Deferred.Deferred<void> | null>(null);
  const changesEnd = yield* Deferred.make<void>();
  const context = yield* Effect.context<never>();
  const run = Effect.runSyncWith(context);
  const group = RpcGroup.make(
    ...Array.from(ZoteroReads.requests.values()).filter(
      (rpc) =>
        rpc._tag === "Configure" ||
        rpc._tag === "ItemQuery" ||
        rpc._tag === "QueryAnswer" ||
        rpc._tag === "NoteRefs" ||
        rpc._tag === "SourceIdentity" ||
        rpc._tag === "Refresh" ||
        rpc._tag === "Changes" ||
        rpc._tag === "Ping",
    ),
  );
  class StandInWorker extends EventTarget {
    readonly endpoint = new EventTarget();
    readonly pending: unknown[] = [];
    listening = false;
    constructor() {
      super();
      run(Queue.offer(spawned, this));
    }
    launch() {
      launchWorker(
        {
          addEventListener: this.endpoint.addEventListener.bind(this.endpoint),
          removeEventListener: this.endpoint.removeEventListener.bind(
            this.endpoint,
          ),
          postMessage: (data) => {
            this.dispatchEvent(new MessageEvent("message", { data }));
            if (Array.isArray(data) && data[0] === 0) {
              this.listening = true;
              for (const message of this.pending.splice(0))
                this.postMessage(message);
            }
          },
          close: () => undefined,
        },
        RpcServer.layer(group).pipe(
          Layer.provide(
            Layer.unwrap(
              RpcWorker.initialMessage(WorkerInitSchema).pipe(
                cannotFail("The test client sends a valid init message"),
                Effect.tap((config) => Queue.offer(initial, config)),
                Effect.as(
                  group.toLayer({
                    Configure: (config) =>
                      Effect.gen(function* () {
                        const file = config as FileReadsConfig;
                        events.push(`configure ${file.databasePath}`);
                        configuring++;
                        yield* Queue.offer(configured, file);
                        const held = yield* Ref.get(holdConfigure);
                        if (held) yield* Deferred.await(held);
                        configuring--;
                      }),
                    ItemQuery: ({ job }) =>
                      Effect.sync(() => {
                        events.push("query");
                        return { command: job.command };
                      }),
                    QueryAnswer: () =>
                      Stream.fromEffect(
                        Effect.sync(() => {
                          events.push(
                            configuring === 0
                              ? "answer"
                              : "answer during configure",
                          );
                        }),
                      ).pipe(Stream.drain),
                    NoteRefs: () => Stream.empty,
                    SourceIdentity: () =>
                      Effect.sync(() => {
                        events.push("identity");
                        return {
                          kind: "file" as const,
                          id: "source-b",
                          databasePath: "/library-b/zotero.sqlite",
                        };
                      }),
                    Refresh: () =>
                      Queue.offer(refreshed, undefined).pipe(Effect.asVoid),
                    Changes: () =>
                      Stream.fromEffect(Deferred.await(changesEnd)).pipe(
                        Stream.drain,
                      ),
                    Ping: () => Effect.void,
                  }),
                ),
              ),
            ),
          ),
        ),
      );
    }
    postMessage(data: unknown) {
      if (!this.listening) this.pending.push(data);
      else
        queueMicrotask(() =>
          this.endpoint.dispatchEvent(new MessageEvent("message", { data })),
        );
    }
    terminate() {}
  }
  vi.stubGlobal("Worker", StandInWorker);
  yield* Effect.addFinalizer(() => Effect.sync(() => vi.unstubAllGlobals()));
  const settings = yield* settingsOf({
    plugin: { loadData: async () => null, saveData: async () => undefined },
  });
  const notifier = testNotifier();
  const noticeContext = yield* Layer.build(
    Layer.mergeAll(
      notifier.layer,
      layerDeviceStorageFrom(new MemoryDeviceStorage()),
      testPluginHost({ manifest: { id: "zotlit" } }).layer,
    ),
  );
  const device = {
    ...packDevice(null, "1.2.0", {}),
    notice: (status: PackBinaryStatus) =>
      Effect.provide(packNotice("core", status), noticeContext),
  };
  const packContext = yield* Layer.build(layerPackDevice({ core: device }));
  const pack = Context.get(packContext, ResourcePackPlatform);
  const host = new MemoryWorkspace();
  const workspaceContext = yield* Layer.build(layerWorkspaceFrom(host));
  const workspace = Context.get(workspaceContext, Workspace);
  return {
    spawned,
    configured,
    events,
    holdConfigure,
    changesEnd,
    initial,
    refreshed,
    settings,
    pack,
    device,
    notifier,
    host,
    workspace,
  };
});

const noSearchTokenizer = stubService<SearchTokenizer["Service"]>(
  "SearchTokenizer",
  { library: Effect.succeed(null), libraries: Stream.empty },
);

it.effect("starts the worker with the loaded folders of the profile", () =>
  Effect.gen(function* () {
    const worker = yield* workerFixture();
    const started = yield* Queue.unbounded<void>();
    const opening = yield* zoteroPrefFixture(() =>
      Queue.offer(started, undefined).pipe(
        Effect.andThen(Effect.sleep("1 second")),
        Effect.as(
          'user_pref("extensions.zotero.useDataDir", true);\nuser_pref("extensions.zotero.dataDir", "/research-data");\nuser_pref("extensions.zotero.baseAttachmentPath", "/papers");',
        ),
      ),
    ).pipe(
      Effect.flatMap((f) =>
        workerClient().pipe(
          Effect.provideService(PluginSettings, worker.settings),
          Effect.provideService(ZoteroPref, f.pref),
          Effect.provideService(ResourcePackPlatform, worker.pack),
          Effect.provideService(ObsidianEnv, testObsidianEnv()),
          Effect.provideService(Workspace, worker.workspace),
          Effect.provideService(SearchTokenizer, noSearchTokenizer),
          Effect.provideService(FileSystem.FileSystem, FileSystem.makeNoop({})),
          Effect.provide(layerBuiltGraph),
        ),
      ),
      Effect.forkChild,
    );
    yield* Queue.take(started);
    yield* TestClock.adjust("1 second");
    (yield* Queue.take(worker.spawned)).launch();
    yield* Fiber.join(opening);
    const item = yield* Queue.take(worker.initial);
    expect(item).toMatchObject({
      databasePath: dbPath("/research-data"),
      baseAttachmentPath: "/papers",
      deferOpen: true,
    });
    worker.host.layoutReady();
    yield* Queue.take(worker.refreshed);
    yield* worker.settings.update({ "zotero.auto-refresh": false });
    expect((yield* Queue.take(worker.configured)).databasePath).toBe(
      dbPath("/research-data"),
    );
  }),
);

it.effect(
  "reconciles preferences changed during the worker connection wait",
  () =>
    Effect.gen(function* () {
      const worker = yield* workerFixture();
      const f = yield* zoteroPrefFixture();
      const opening = yield* workerClient().pipe(
        Effect.provideService(PluginSettings, worker.settings),
        Effect.provideService(ZoteroPref, f.pref),
        Effect.provideService(ResourcePackPlatform, worker.pack),
        Effect.provideService(ObsidianEnv, testObsidianEnv()),
        Effect.provideService(Workspace, worker.workspace),
        Effect.provideService(SearchTokenizer, noSearchTokenizer),
        Effect.provideService(FileSystem.FileSystem, FileSystem.makeNoop({})),
        Effect.provide(layerBuiltGraph),
        Effect.forkChild,
      );
      const spawned = yield* Queue.take(worker.spawned);
      yield* f.pref.setDataDir("/changed-during-connect");
      spawned.launch();
      yield* Fiber.join(opening);
      expect((yield* Queue.take(worker.configured)).databasePath).toBe(
        dbPath("/changed-during-connect"),
      );
    }),
);

it.effect(
  "sends a query to the worker after the Configure of changed preferences that is still in flight",
  () =>
    Effect.gen(function* () {
      const worker = yield* workerFixture();
      const f = yield* zoteroPrefFixture();
      const opening = yield* workerClient().pipe(
        Effect.provideService(PluginSettings, worker.settings),
        Effect.provideService(ZoteroPref, f.pref),
        Effect.provideService(ResourcePackPlatform, worker.pack),
        Effect.provideService(ObsidianEnv, testObsidianEnv()),
        Effect.provideService(Workspace, worker.workspace),
        Effect.provideService(SearchTokenizer, noSearchTokenizer),
        Effect.provideService(FileSystem.FileSystem, FileSystem.makeNoop({})),
        Effect.provide(layerBuiltGraph),
        Effect.forkChild,
      );
      (yield* Queue.take(worker.spawned)).launch();
      const reads = yield* Fiber.join(opening);
      const held = yield* Deferred.make<void>();
      yield* Ref.set(worker.holdConfigure, held);
      yield* f.pref.setDataDir("/library-b");
      yield* Queue.take(worker.configured);
      const job: QueryTypedJob = {
        id: "q",
        command: "zotlit:query-schema",
        schema: false,
        customFields: true,
        vault: { name: "Research", path: "/vaults/research" },
        scope: MY_LIBRARY_SCOPE,
        attachmentPaths: { dataDir: "/library-b", baseAttachmentPath: null },
      };
      const asked = yield* Effect.forkChild(reads.ItemQuery({ job }), {
        startImmediately: true,
      });
      yield* Stream.runDrain(reads.NoteRefs({ itemIDs: [] }));
      expect(worker.events).toEqual([`configure ${dbPath("/library-b")}`]);
      yield* Deferred.succeed(held, undefined);
      yield* Fiber.join(asked);
      expect(worker.events).toEqual([
        `configure ${dbPath("/library-b")}`,
        "query",
      ]);
    }),
);

it.effect(
  "opens the answer stream of a query after the Configure of changed preferences that is still in flight",
  () =>
    Effect.gen(function* () {
      const worker = yield* workerFixture();
      const f = yield* zoteroPrefFixture();
      const opening = yield* workerClient().pipe(
        Effect.provideService(PluginSettings, worker.settings),
        Effect.provideService(ZoteroPref, f.pref),
        Effect.provideService(ResourcePackPlatform, worker.pack),
        Effect.provideService(ObsidianEnv, testObsidianEnv()),
        Effect.provideService(Workspace, worker.workspace),
        Effect.provideService(SearchTokenizer, noSearchTokenizer),
        Effect.provideService(FileSystem.FileSystem, FileSystem.makeNoop({})),
        Effect.provide(layerBuiltGraph),
        Effect.forkChild,
      );
      (yield* Queue.take(worker.spawned)).launch();
      const reads = yield* Fiber.join(opening);
      const held = yield* Deferred.make<void>();
      yield* Ref.set(worker.holdConfigure, held);
      yield* f.pref.setDataDir("/library-b");
      yield* Queue.take(worker.configured);
      const job: QueryJob = {
        id: "q",
        command: "zotlit:query-schema",
        schema: true,
        pluginVersion: "2.2.0",
        vault: { name: "Research", path: "/vaults/research" },
        scope: MY_LIBRARY_SCOPE,
        attachmentPaths: { dataDir: "/library-b", baseAttachmentPath: null },
      };
      const asked = yield* Effect.forkChild(
        Stream.runDrain(reads.QueryAnswer({ job })),
        {
          startImmediately: true,
        },
      );
      yield* Stream.runDrain(reads.NoteRefs({ itemIDs: [] }));
      expect(worker.events).toEqual([`configure ${dbPath("/library-b")}`]);
      yield* Deferred.succeed(held, undefined);
      yield* Fiber.join(asked);
      expect(worker.events).toEqual([
        `configure ${dbPath("/library-b")}`,
        "answer",
      ]);
    }),
);

it.effect(
  "asks the worker for the source identity after the Configure of changed preferences that is still in flight",
  () =>
    Effect.gen(function* () {
      const worker = yield* workerFixture();
      const f = yield* zoteroPrefFixture();
      const opening = yield* workerClient().pipe(
        Effect.provideService(PluginSettings, worker.settings),
        Effect.provideService(ZoteroPref, f.pref),
        Effect.provideService(ResourcePackPlatform, worker.pack),
        Effect.provideService(ObsidianEnv, testObsidianEnv()),
        Effect.provideService(Workspace, worker.workspace),
        Effect.provideService(SearchTokenizer, noSearchTokenizer),
        Effect.provideService(FileSystem.FileSystem, FileSystem.makeNoop({})),
        Effect.provide(layerBuiltGraph),
        Effect.forkChild,
      );
      (yield* Queue.take(worker.spawned)).launch();
      const reads = yield* Fiber.join(opening);
      const held = yield* Deferred.make<void>();
      yield* Ref.set(worker.holdConfigure, held);
      yield* f.pref.setDataDir("/library-b");
      yield* Queue.take(worker.configured);
      const asked = yield* Effect.forkChild(reads.SourceIdentity({}), {
        startImmediately: true,
      });
      yield* Stream.runDrain(reads.NoteRefs({ itemIDs: [] }));
      expect(worker.events).toEqual([`configure ${dbPath("/library-b")}`]);
      yield* Deferred.succeed(held, undefined);
      yield* Fiber.join(asked);
      expect(worker.events).toEqual([
        `configure ${dbPath("/library-b")}`,
        "identity",
      ]);
    }),
);

it.effect(
  "fails a query behind an in-flight Configure with DbUnavailable when the worker stops",
  () =>
    Effect.gen(function* () {
      const worker = yield* workerFixture();
      const f = yield* zoteroPrefFixture();
      const opening = yield* workerClient().pipe(
        Effect.provideService(PluginSettings, worker.settings),
        Effect.provideService(ZoteroPref, f.pref),
        Effect.provideService(ResourcePackPlatform, worker.pack),
        Effect.provideService(ObsidianEnv, testObsidianEnv()),
        Effect.provideService(Workspace, worker.workspace),
        Effect.provideService(SearchTokenizer, noSearchTokenizer),
        Effect.provideService(FileSystem.FileSystem, FileSystem.makeNoop({})),
        Effect.provide(layerBuiltGraph),
        Effect.forkChild,
      );
      (yield* Queue.take(worker.spawned)).launch();
      const reads = yield* Fiber.join(opening);
      const deferred = yield* Deferred.make<void>();
      yield* Ref.set(worker.holdConfigure, deferred);
      yield* f.pref.setDataDir("/library-b");
      yield* Queue.take(worker.configured);
      const asked = yield* Effect.forkChild(reads.SourceIdentity({}), {
        startImmediately: true,
      });
      yield* Deferred.succeed(worker.changesEnd, undefined);
      const exit = yield* Fiber.await(asked).pipe(Effect.timeout("2 seconds"));
      expect(exit).toMatchObject({
        _tag: "Failure",
        cause: {
          reasons: [
            {
              error: {
                _tag: "DbUnavailable",
                message: "The database worker connection ended",
              },
            },
          ],
        },
      });
    }),
);

it.effect(
  "without the Resource Pack, fails each read with the pack sentence and shows the pack prompt, and starts the worker from the pack once it is installed",
  () =>
    Effect.gen(function* () {
      const text = new TextEncoder().encode("(() => {})();\n");
      script.current = {
        kind: "pack",
        entry: {
          name: "zotero-reads-worker",
          version: "1.0.0",
          sha256: yield* Effect.promise(() => sha256Hex(text)),
        },
      };
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          script.current = { kind: "inline", text: "" };
        }),
      );
      const worker = yield* workerFixture();
      const f = yield* zoteroPrefFixture();
      const reads = yield* workerClient().pipe(
        Effect.provideService(PluginSettings, worker.settings),
        Effect.provideService(ZoteroPref, f.pref),
        Effect.provideService(ResourcePackPlatform, worker.pack),
        Effect.provideService(ObsidianEnv, testObsidianEnv()),
        Effect.provideService(Workspace, worker.workspace),
        Effect.provideService(SearchTokenizer, noSearchTokenizer),
        Effect.provideService(FileSystem.FileSystem, FileSystem.makeNoop({})),
        Effect.provide(layerBuiltGraph),
      );
      const refused = yield* Effect.flip(reads.SourceIdentity({}));
      expect(refused).toMatchObject({
        _tag: "DbUnavailable",
        message: packStatusSentence("core", { kind: "pack-absent" }),
        pack: { kind: "pack-absent" },
      });
      expect(worker.notifier.notices).toHaveLength(1);
      const before = yield* Queue.size(worker.spawned);
      expect(before).toBe(0);

      const installed = yield* Effect.promise(() =>
        packFile({ "zotero-reads-worker": text }),
      );
      worker.device.install(installed);
      worker.device.announce();
      (yield* Queue.take(worker.spawned)).launch();
      yield* Queue.take(worker.refreshed);
      const identity = yield* reads.SourceIdentity({});
      expect(identity).toMatchObject({ id: "source-b" });
    }),
);

it.effect(
  "starts the worker from the Resource Pack that arrives during the first read without it",
  () =>
    Effect.gen(function* () {
      const text = new TextEncoder().encode("(() => {})();\n");
      script.current = {
        kind: "pack",
        entry: {
          name: "zotero-reads-worker",
          version: "1.0.0",
          sha256: yield* Effect.promise(() => sha256Hex(text)),
        },
      };
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          script.current = { kind: "inline", text: "" };
        }),
      );
      const worker = yield* workerFixture();
      const f = yield* zoteroPrefFixture();
      const installed = yield* Effect.promise(() =>
        packFile({ "zotero-reads-worker": text }),
      );
      const { device } = worker;
      let arrives = true;
      const packContext = yield* Layer.build(
        layerPackDevice({
          core: {
            ...device,
            locate: Effect.tap(device.locate, () =>
              Effect.sync(() => {
                if (!arrives) return;
                arrives = false;
                device.install(installed);
                device.announce();
              }),
            ),
          },
        }),
      );
      yield* workerClient().pipe(
        Effect.provideService(PluginSettings, worker.settings),
        Effect.provideService(ZoteroPref, f.pref),
        Effect.provide(packContext),
        Effect.provideService(ObsidianEnv, testObsidianEnv()),
        Effect.provideService(Workspace, worker.workspace),
        Effect.provideService(SearchTokenizer, noSearchTokenizer),
        Effect.provideService(FileSystem.FileSystem, FileSystem.makeNoop({})),
        Effect.provide(layerBuiltGraph),
        Effect.forkChild,
      );

      const spawned = yield* Queue.take(worker.spawned).pipe(
        Effect.timeoutOption("2 seconds"),
        TestClock.withLive,
      );

      expect(spawned._tag).toBe("Some");
      if (spawned._tag === "Some") spawned.value.launch();
      yield* Queue.take(worker.refreshed);
    }),
);
