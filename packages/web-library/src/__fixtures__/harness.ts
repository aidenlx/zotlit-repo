import { sql } from "@zotlit/sqlite";
import { Effect, Redacted } from "effect";

import type { ZoteroWriteDatabase } from "@zotlit/db";
import { closeState, createReplica, drain } from "@zotlit/db/replica";
import { hasTable } from "@zotlit/db/__fixtures__/internals";
import type { AppliedLibrary, BuiltLibrary, RemoteLibrary } from "@zotlit/db/replica";
import { replicaViolations } from "@zotlit/db/replica/invariants";
import type { ReplicaCheckOptions } from "@zotlit/db/replica/invariants";
import { openNodeReplica } from "@zotlit/db/replica/parity-pair";
import type { ReplicaClient } from "@zotlit/db/replica/parity-pair";
import { cannotFail } from "@zotlit/shared/cannot-fail";
import type { KeyDescription as WebApiKey } from "@zotlit/zotero-api";

import { layerWebApiFetch } from "./fake-zotero-api.ts";
import type { WebApiFetch } from "./fake-zotero-api.ts";
import { startFakeZoteroServer } from "./fake-zotero-server.ts";
import type { FakeZoteroServer } from "./fake-zotero-server.ts";
import { openScenarioApi } from "./scenario.ts";

import type { WebApiRead } from "#api-client.ts";
import {
  closeSteps,
  deltaSteps,
  downloadReplica,
  stageOn,
  verifyKey,
} from "#index.ts";
import type {
  DownloadOptions,
  DownloadReport,
  ReplicaStage,
  SyncProgress,
  WebLibrarySyncError,
} from "#index.ts";
import type { ScenarioApi } from "./scenario.ts";

export interface SyncHarness extends ScenarioApi {
  readonly server: FakeZoteroServer;
  readonly replica: ReplicaClient;
  readonly openReplica: () => ReplicaClient;
  readonly replaceReplica: (next: ReplicaClient) => void;
  readonly progress: SyncProgress[];
  readonly download: (
    key?: string,
    fetch?: WebApiFetch,
  ) => Effect.Effect<DownloadReport, WebLibrarySyncError>;
  readonly apply: () => AppliedLibrary[];
}

export interface SyncHarnessOptions {
  readonly budgetBytes?: number;
  readonly objectsPerRequest?: number;
  readonly waveSize?: number;
  readonly access?: WebApiKey["access"];
  readonly openReplica?: () => ReplicaClient;
  readonly onAnswer?: (path: string, answer: unknown) => void;
}

export function expectReplicaInvariants(
  db: ZoteroWriteDatabase,
  options?: ReplicaCheckOptions,
): void {
  const violations = replicaViolations(db, options);
  if (violations.length > 0)
    throw new Error(
      `The replica breaks its rules: ${JSON.stringify(violations)}`,
    );
}

export function isBuilding(db: ZoteroWriteDatabase): boolean {
  return hasTable(db, "replicaBuildSearch");
}

const downloads = new WeakMap<ZoteroWriteDatabase, DownloadReport>();

const inboxRows = (db: ZoteroWriteDatabase) =>
  Number(
    db.get<{ n: number }>(sql`select count(*) as n from replicaInbox`)!.n,
  );

function stagedOnce(db: ZoteroWriteDatabase, appended: number[]): ReplicaStage {
  const stage = stageOn(db);
  return (write) => {
    const before = inboxRows(db);
    const result = stage(write);
    appended.push(inboxRows(db) - before);
    return result;
  };
}

export function downloadTo(db: ZoteroWriteDatabase, options: DownloadOptions) {
  const appended: number[] = [];
  return downloadReplica(stagedOnce(db, appended), {
    build: isBuilding(db),
    ...options,
  }).pipe(
    Effect.tap((report) => {
      const most = Math.max(0, ...appended);
      if (most > 1)
        return cannotFail(
          "A staging transaction appends at most one inbox row",
          new Error(`One staging transaction appended ${most} inbox rows`),
        );
      return Effect.sync(() => {
        downloads.set(db, report);
      });
    }),
  );
}

const CLOSE_TIME = Temporal.Instant.from("2026-01-01T00:00:00Z");

export function runClose(
  db: ZoteroWriteDatabase,
  {
    built = [],
    listed = db
      .all<{ type: "user" | "group"; id: number }>(
        sql`select libraryType as type, remoteID as id from replicaSyncLibraries`,
      )
      .map(({ type, id }) => ({ type, id: Number(id) })),
    now = CLOSE_TIME,
    commits = Infinity,
  }: {
    readonly built?: readonly BuiltLibrary[];
    readonly listed?: readonly RemoteLibrary[] | null;
    readonly now?: Temporal.Instant;
    readonly commits?: number;
  } = {},
): AppliedLibrary[] | null {
  const steps = closeSteps(db, built, { now, listed });
  let left = commits;
  db.run(sql`begin immediate`);
  try {
    for (;;) {
      const next = steps.next();
      if (next.done) {
        db.run(sql`commit`);
        return next.value;
      }
      if (
        next.value &&
        !(
          Number.isInteger(next.value.applied) &&
          Number.isInteger(next.value.total)
        )
      )
        throw new Error(
          `The close reported the progress ${next.value.applied} of ${next.value.total}`,
        );
      if (next.value?.commit) {
        db.run(sql`commit`);
        if (--left === 0) return null;
        db.run(sql`begin immediate`);
      }
    }
  } catch (cause) {
    db.run(sql`rollback`);
    throw cause;
  }
}

export function applyDownloaded(
  db: ZoteroWriteDatabase,
  {
    now = CLOSE_TIME,
    locale,
  }: {
    readonly now?: Temporal.Instant;
    readonly locale?: string;
  } = {},
): AppliedLibrary[] {
  const report = downloads.get(db);
  downloads.delete(db);
  let applied: AppliedLibrary[] = [];
  if (isBuilding(db)) {
    if ((report?.built.length ?? 0) === 0 && closeState(db) !== "started") return [];
    applied =
      runClose(db, {
        now,
        ...(report ? { built: report.built, listed: report.listed } : {}),
      }) ?? [];
  } else if (report?.changes || closeState(db) === "closed") {
    const changes = report?.changes ?? { libraries: [], removed: [] };
    applied = db.transaction(() =>
      drain(deltaSteps(db, changes, { now, locale })),
    );
  }
  expectReplicaInvariants(db, { complete: true });
  return applied;
}

export function syncHarness({
  access,
  budgetBytes,
  objectsPerRequest,
  waveSize,
  openReplica = openNodeReplica,
  onAnswer,
}: SyncHarnessOptions = {}) {
  return Effect.acquireRelease(
    Effect.promise(async (): Promise<SyncHarness> => {
      const scenario = openScenarioApi(access);
      const server = await startFakeZoteroServer(scenario.api);
      let replica = openReplica();
      createReplica(replica.db);
      const progress: SyncProgress[] = [];
      return {
        ...scenario,
        server,
        get replica() {
          return replica;
        },
        openReplica: () => {
          const next = openReplica();
          createReplica(next.db);
          return next;
        },
        replaceReplica: (next) => {
          replica.close();
          replica = next;
        },
        progress,
        download: (
          key = scenario.key,
          fetch: WebApiFetch = (url, init) => globalThis.fetch(url, init),
        ) => {
          const client = {
            apiKey: Redacted.make(key),
            baseUrl: server.url,
          };
          const observed =
            onAnswer === undefined
              ? Effect.succeed({})
              : Effect.map(verifyKey(client), (verified) => ({
                  verified: {
                    ...verified,
                    client: {
                      ...verified.client,
                      read: <A, E>(request: WebApiRead<A, E>) =>
                        Effect.tap(verified.client.read(request), (answer) =>
                          Effect.sync(() => onAnswer(request.path, answer)),
                        ),
                    },
                  },
                }));
          return Effect.flatMap(observed, (observedKey) =>
            downloadTo(replica.db, {
              budgetBytes,
              ...(objectsPerRequest !== undefined && { objectsPerRequest }),
              ...(waveSize !== undefined && { waveSize }),
              ...client,
              ...observedKey,
              onProgress: (event) => {
                expectReplicaInvariants(replica.db, { inPass: true });
                progress.push(event);
              },
            }),
          ).pipe(
            Effect.tap((report) =>
              Effect.sync(() => {
                expectReplicaInvariants(replica.db, {
                  listed: report.libraries
                    .filter((library) => library.outcome !== "removed")
                    .map(({ library }) => library),
                });
              }),
            ),
            Effect.ensuring(
              Effect.sync(() =>
                expectReplicaInvariants(replica.db, { inPass: true }),
              ),
            ),
            Effect.provide(layerWebApiFetch(fetch)),
          );
        },
        apply: () => applyDownloaded(replica.db),
      };
    }),
    (harness) =>
      Effect.promise(async () => {
        await harness.server.close();
        harness.replica.close();
        harness[Symbol.dispose]();
      }),
  );
}

export function syncAndApply(harness: SyncHarness) {
  return Effect.map(harness.download(), (report) => ({
    report,
    applied: harness.apply(),
  }));
}

export function libraryVersions(db: ZoteroWriteDatabase): Record<string, number> {
  return Object.fromEntries(
    db
      .all<{ type: string; groupID: number | null; version: number }>(
        sql`select l.type, g.groupID, l.version from libraries l left join groups g using (libraryID)`,
      )
      .map((row) => [
        row.groupID === null ? "user" : `group:${row.groupID}`,
        Number(row.version),
      ]),
  );
}
