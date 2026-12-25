import { Effect, FileSystem, Ref, Semaphore, Stream } from "effect";
import workerScript from "virtual:zotero-reads-worker";

import { requireElectronRemote } from "@zotlit/obsidian-desktop/require.ts";
import type { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import type { DeviceStorage } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import { ObsidianEnv } from "@zotlit/obsidian-kit/obsidian-env.ts";
import { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import type { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { forkAfterGraph } from "@zotlit/plugin-kernel/graph-built.ts";
import type { ZoteroReadMode } from "@zotlit/plugin-services/core/database/settings.ts";
import type { Settings } from "@zotlit/plugin-services/core/settings/schema.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import {
  localSearchPath,
  pdfTextPath,
  replicaFolder,
} from "@zotlit/plugin-services/desktop/library-source/stored-replica.ts";
import { SearchTokenizer } from "@zotlit/plugin-services/desktop/search-tokenizer/service.ts";
import { packNotice } from "@zotlit/plugin-services/obsidian/managed-binary/pack-notice.ts";
import { ResourcePackPlatform } from "@zotlit/plugin-services/obsidian/managed-binary/pack-platform.ts";
import { packStatusSentence } from "@zotlit/plugin-services/obsidian/managed-binary/pack-row.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import {
  connectWorker,
  makeWorkerReads,
} from "@zotlit/zotero-reads/client/worker-host.ts";
import { DbUnavailable } from "@zotlit/zotero-reads/contract/rpc.ts";
import type {
  FileReadsConfig,
  ZoteroReadsClient,
} from "@zotlit/zotero-reads/contract/rpc.ts";
import {
  reapReadClones,
  reapWorkerSnapshots,
} from "@zotlit/zotero-reads/desktop/reap-temps.ts";

type Expect<T extends true> = T;
type Equals<A, B> = [A, B] extends [B, A] ? true : false;
type _ReadMode = Expect<Equals<FileReadsConfig["readMode"], ZoteroReadMode>>;
type _LogLevel = Expect<
  Equals<FileReadsConfig["logLevel"], Settings["log.level"]>
>;

const sourceOf = ({
  databasePath,
  sourceId,
}: {
  readonly databasePath: string;
  readonly sourceId: string | null;
}) => ({ databasePath, sourceId });

const sameSearchIndex = (
  a: FileReadsConfig["searchIndex"],
  b: FileReadsConfig["searchIndex"],
) =>
  a?.library === b?.library && a?.version === b?.version && a?.path === b?.path;

const sameConfig = (a: FileReadsConfig, b: FileReadsConfig) =>
  a.databasePath === b.databasePath &&
  a.sourceId === b.sourceId &&
  a.baseAttachmentPath === b.baseAttachmentPath &&
  a.readMode === b.readMode &&
  a.autoRefresh === b.autoRefresh &&
  sameSearchIndex(a.searchIndex, b.searchIndex) &&
  a.logLevel === b.logLevel;

const makeConfigurePush = (
  config: Ref.Ref<FileReadsConfig>,
  configuration: Effect.Effect<FileReadsConfig>,
  send: (next: FileReadsConfig) => Effect.Effect<void>,
): Effect.Effect<{
  readonly push: Effect.Effect<void>;
  readonly delivered: Effect.Effect<void>;
}> =>
  Effect.map(Semaphore.make(1), (turn) => ({
    push: turn.withPermits(1)(
      Effect.gen(function* () {
        const next = yield* configuration;
        const changed = yield* Ref.modify(config, (current) =>
          sameConfig(next, current) ? [false, current] : [true, next],
        );
        if (changed) yield* send(next);
      }),
    ),
    delivered: turn.withPermits(1)(Effect.void),
  }));

const queriesAfterConfigure = (
  reads: ZoteroReadsClient,
  delivered: Effect.Effect<void>,
): ZoteroReadsClient => ({
  ...reads,
  ItemQuery: (payload, options) =>
    Effect.andThen(delivered, reads.ItemQuery(payload, options)),
  QueryAnswer: ((
    payload: Parameters<ZoteroReadsClient["QueryAnswer"]>[0],
    options?: Parameters<ZoteroReadsClient["QueryAnswer"]>[1],
  ) =>
    options?.asQueue
      ? Effect.andThen(
          delivered,
          reads.QueryAnswer(payload, { ...options, asQueue: true }),
        )
      : Stream.unwrap(
          Effect.as(
            delivered,
            reads.QueryAnswer(payload, { ...options, asQueue: false }),
          ),
        )) as ZoteroReadsClient["QueryAnswer"],
  SourceIdentity: (payload, options) =>
    Effect.andThen(delivered, reads.SourceIdentity(payload, options)),
});

export const workerClient = Effect.fn("ZoteroReads.workerClient")(function* () {
  const settings = yield* PluginSettings;
  const pref = yield* ZoteroPref;
  const pack = (yield* ResourcePackPlatform).core;
  const { appId } = yield* ObsidianEnv;
  const workspace = yield* Workspace;
  const fs = yield* FileSystem.FileSystem;
  const tokenizer = yield* SearchTokenizer;
  yield* forkAfterGraph(reapReadClones());
  const searchIndexOf = Effect.map(tokenizer.library, (library) => {
    if (library === null) return null;
    const userData = requireElectronRemote().app.getPath("userData");
    return {
      ...library,
      path: localSearchPath(replicaFolder(userData, appId)),
      pdfTextPath: pdfTextPath(userData),
    };
  });
  const searchIndexOfResult = yield* searchIndexOf;
  const searchIndex = yield* Ref.make(searchIndexOfResult);
  const configuration = Effect.gen(function* () {
    const current = yield* settings.current;
    const currentResult = yield* pref.current;
    return {
      ...sourceOf(currentResult),
      baseAttachmentPath: currentResult.baseAttachmentPath,
      readMode: current["zotero.read-mode"],
      autoRefresh: current["zotero.auto-refresh"],
      searchIndex: yield* Ref.get(searchIndex),
      logLevel: current["log.level"],
    } satisfies FileReadsConfig;
  });
  const configurationResult = yield* configuration;
  const config = yield* Ref.make<FileReadsConfig>(configurationResult);
  const opening = yield* Ref.make<"waiting" | "held" | "ready">("waiting");
  const notices = yield* Effect.context<
    DeviceStorage | Notifier | PluginHost
  >();
  const source = pack.readScript(workerScript).pipe(
    Effect.catchTag("PackScriptRefused", ({ status }) =>
      Effect.andThen(
        packNotice("core", status).pipe(Effect.provide(notices)),
        Effect.fail(
          DbUnavailable.make({
            message: packStatusSentence("core", status),
            pack: status,
          }),
        ),
      ),
    ),
  );
  const reads = yield* makeWorkerReads(
    Effect.flatMap(source, (script) =>
      connectWorker(script, Ref.get(config), {
        reapSnapshots: reapWorkerSnapshots,
        deferOpen: Ref.modify(opening, (state) =>
          state === "ready" ? [false, state] : [true, "held" as const],
        ),
      }),
    ).pipe(Effect.provideService(FileSystem.FileSystem, fs)),
  );
  yield* workspace.layoutReady.pipe(
    Effect.andThen(Ref.getAndSet(opening, "ready")),
    Effect.flatMap((before) =>
      before === "held" ? Effect.ignore(reads.Refresh()) : Effect.void,
    ),
    Effect.forkScoped({ startImmediately: true }),
  );
  const { push, delivered } = yield* makeConfigurePush(
    config,
    configuration,
    (next) => Effect.ignore(reads.Configure(next)),
  );
  yield* Stream.mergeAll(
    [
      Stream.as(settings.changes, undefined),
      Stream.as(pref.changes, undefined),
      Stream.as(pack.changes, "pack" as const),
    ],
    { concurrency: "unbounded" },
  ).pipe(
    Stream.runForEach((change) =>
      change === "pack"
        ? Effect.andThen(
            Effect.flatMap(searchIndexOf, (next) => Ref.set(searchIndex, next)),
            Effect.andThen(push, Effect.ignore(reads.Refresh())),
          )
        : push,
    ),
    Effect.forkScoped({ startImmediately: true }),
  );
  yield* push;
  return queriesAfterConfigure(reads, delivered);
});
