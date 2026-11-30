import { writeFile } from "node:fs/promises";

import {
  workloadCaseResult,
  WORKLOAD_SCHEMA,
} from "@zotlit/web-library/fake-zotero-api/workload-cases";
import type {
  WorkloadCase,
  WorkloadSample,
  LibraryCounts,
} from "@zotlit/web-library/fake-zotero-api/workload-cases";
import {
  startWorkloadServer,
  WORKLOAD_CONTROL_PREFIX,
} from "@zotlit/web-library/fake-zotero-api/workload-server";

import type { ManifestCase } from "./server.ts";

interface Advanced {
  changedObjects: number;
  libraryVersions: Record<string, number>;
}

interface ObservedSync {
  from: number;
  end: number;
  apply: {
    beganAt: number;
    applyMillis: number;
    indexMillis: number;
    closedMillis: number;
  } | null;
  versions: readonly [string, number | null][];
}

interface WorkloadObservation {
  readonly case: string;
  readonly details: {
    readonly library: LibraryCounts;
    readonly workloadSync: ObservedSync;
    readonly remote: {
      requests: number;
      libraryVersions: Record<string, number>;
    };
    readonly advanced?: Advanced;
    readonly witness?: { ok: boolean; key: string };
  };
  readonly cells: readonly unknown[];
  readonly storage: { poolBytes: number };
}

export async function serveBenchWorkloads({
  host,
  profiles,
  scale,
  selection,
  ops,
}: {
  host: string;
  profiles: string;
  scale: number;
  selection: string;
  ops?: readonly string[];
}) {
  const server = await startWorkloadServer({ host });
  async function control<T>(
    route: string,
    params: Record<string, string>,
    method = "GET",
  ) {
    const url = new URL(`${WORKLOAD_CONTROL_PREFIX}/${route}`, server.url);
    for (const [key, value] of Object.entries(params))
      url.searchParams.set(key, value);
    const response = await fetch(url, { method });
    if (!response.ok) throw new Error(await response.text());
    return (await response.json()) as T;
  }
  const choices = selection.split(",").filter(Boolean);
  const catalog = await control<WorkloadCase[]>("cases", {
    profiles,
    scale: String(scale),
  });
  const selected = catalog.filter((entry) =>
    choices.length
      ? choices.includes(entry.name)
      : entry.frequency === "common",
  );
  if (!selected.length) {
    await server.close();
    throw new Error("No workload matched the selection");
  }
  const cases: ManifestCase[] = selected.map((entry) => ({
    name: entry.name,
    steps: [
      { kind: "reset", description: entry.name },
      {
        kind: "first-answers",
        label: entry.change === "first-build" ? "first-build" : "warm library",
      },
      ...(entry.change === "first-build"
        ? []
        : [
            { kind: "advance", description: entry.change },
            {
              kind: "interact",
              sync: true,
              label: entry.change,
              ...(ops && { ops }),
            },
          ]),
    ],
  }));
  let startRequests = 0;
  let currentWitness: (() => unknown) | undefined;
  let previous: Record<string, number> = {};
  const startedAt = Temporal.Now.instant().toString();
  return {
    cases,
    url: server.url,
    close: () => server.close(),
    async stats() {
      return {
        requests: server.api.requests.length - startRequests,
        witness: currentWitness?.(),
        libraryVersions: (await control<Advanced>("state", {})).libraryVersions,
      };
    },
    async step(name: string, kind: "reset" | "advance") {
      if (kind === "reset") {
        const served = await control<{
          baseUrl: string;
          apiKey: string;
          userID: number;
          library: LibraryCounts;
        }>("serve", { case: name }, "POST");
        currentWitness = undefined;
        previous = (await control<Advanced>("state", {})).libraryVersions;
        startRequests = server.api.requests.length;
        const records = Array.from(
          server.api.user.items.values(),
          (record) => record.data,
        );
        const paper =
          records.find(
            (data) =>
              typeof data.title === "string" &&
              data.title &&
              typeof data.citationKey === "string" &&
              data.citationKey,
          ) ??
          records.find(
            (data) =>
              typeof data.title === "string" &&
              data.title &&
              !data.parentItem &&
              !["attachment", "note", "annotation"].includes(data.itemType),
          );
        if (!paper || typeof paper.title !== "string")
          throw new Error(`No regular personal paper in ${name}`);
        return {
          apiUrl: served.baseUrl,
          account: { apiKey: served.apiKey, userID: served.userID },
          library: served.library,
          target: {
            title: paper.title,
            key: paper.key,
            queryText: paper.title.slice(0, 20),
            citekey:
              (typeof paper.citationKey === "string" && paper.citationKey) ||
              null,
          },
        };
      }
      startRequests = server.api.requests.length;
      const { changedObjects } = await control<Advanced>(
        "advance",
        { case: name },
        "POST",
      );
      const { libraryVersions } = await control<Advanced>("state", {});
      const library = [server.api.user, ...server.api.groups.values()].find(
        (lib) => lib.version !== previous[`${lib.ref.type}:${lib.ref.id}`],
      );
      const since =
        library && (previous[`${library.ref.type}:${library.ref.id}`] ?? 0);
      const firstChanged =
        library &&
        [...library.items.values()].find(
          (row) =>
            row.version > since! &&
            (row.data.itemType === "annotation" ||
              (typeof row.data.title === "string" &&
                !row.data.parentItem &&
                !["attachment", "note"].includes(row.data.itemType))),
        );
      currentWitness = () => {
        const item =
          firstChanged && library?.items.get(firstChanged.data.key)?.data;
        return library && item
          ? {
              library: library.ref,
              key: item.key,
              kind: item.itemType === "annotation" ? "annotation" : "paper",
              title: item.title,
              color: item.annotationColor,
              comment: item.annotationComment,
              parentKey: item.parentItem,
              deleted: !!item.deleted,
            }
          : null;
      };
      const witness = currentWitness();
      if (ops?.includes("editor-input")) {
        const user = server.api.user;
        const version = previous[`user:${user.ref.id}`]!;
        const stable = [...user.items.values()].find(
          ({ data, version: itemVersion }) =>
            itemVersion <= version &&
            !data.deleted &&
            !data.parentItem &&
            typeof data.title === "string" &&
            data.title.length >= 3 &&
            !["attachment", "note", "annotation"].includes(data.itemType),
        )?.data;
        if (!stable || typeof stable.title !== "string")
          throw new Error("No unchanged paper for editor input");
        return {
          advanced: { changedObjects, libraryVersions },
          witness,
          target: {
            key: stable.key,
            title: stable.title,
            queryText: stable.title.slice(0, 20),
            citekey:
              (typeof stable.citationKey === "string" && stable.citationKey) ||
              null,
          },
        };
      }
      return { advanced: { changedObjects, libraryVersions }, witness };
    },
    async writeResult({
      path,
      parsed,
      build,
      target,
    }: {
      path: string;
      parsed: Record<string, unknown>;
      build: { commit: string; branch: string; dirty: boolean };
      target: string;
    }) {
      const runs = parsed.runs as WorkloadObservation[];
      const results = selected.map((entry) => {
        const group = runs.filter((run) => run.case === entry.name);
        if (!group.length) throw new Error(`Missing run for ${entry.name}`);
        const observed = group.map((run) => {
          const sync = run.details.workloadSync;
          const delta = run.details.advanced;
          const expected = Object.entries(run.details.remote.libraryVersions);
          const actual = new Map(sync.versions);
          const versionsMatch =
            actual.size === expected.length &&
            expected.every(([id, version]) => actual.get(id) === version);
          const sample: WorkloadSample = {
            totalMs: sync.end - sync.from,
            downloadMs: Math.max(
              0,
              (sync.apply?.beganAt ?? sync.end) - sync.from,
            ),
            applyMs: sync.apply?.applyMillis ?? null,
            readGateClosedMs: sync.apply?.closedMillis ?? null,
            applies: sync.apply ? 1 : 0,
            changedObjects:
              delta?.changedObjects ?? run.details.library.objects,
            fileBytes: run.storage.poolBytes,
            serveMs: null,
            decodeMs: null,
            stagingMs: null,
            downloadCheckpointMs: null,
            waitMs: null,
            applyStepsMs: null,
            commitMs: null,
            indexMs: sync.apply?.indexMillis ?? null,
            publishMs: null,
            checkpointMs: null,
            firstBorrowMs: null,
            firstReadMs: null,
            stageWrites: null,
            stageStatements: null,
            stageChanges: null,
            applyStatements: null,
            applyChanges: null,
            requests: run.details.remote.requests,
            fetchedObjects: null,
            memoryStartBytes: null,
            memoryPeakBytes: null,
            memoryPeakDeltaBytes: null,
            memoryKind: null,
          };
          return {
            sample,
            versionsMatch,
            expected: Object.fromEntries(expected),
            actual: sync.versions,
            cells: run.cells,
            details: run.details,
          };
        });
        return {
          ...workloadCaseResult(target, entry, {
            library: group[0]!.details.library,
            runs: observed.map((r) => r.sample),
            checks: {
              library: observed.every(
                (r) => r.versionsMatch && r.details.witness?.ok !== false,
              )
                ? "skipped"
                : "fail",
              rebuild: "skipped",
              nextSync: "skipped",
              skippedBecause:
                "The foreground journey checks the visible versions. The workload conformance runner compares all records and the next sync.",
            },
            differences: observed
              .filter(
                (r) => !r.versionsMatch || r.details.witness?.ok === false,
              )
              .map(({ expected, actual, details }) => ({
                expected,
                actual,
                witness: details.witness,
              })),
          }),
          perceived: observed.map(({ cells, details, versionsMatch }) => ({
            cells,
            details,
            versionsMatch,
          })),
        };
      });
      await writeFile(
        `${path.slice(0, -5)}.workloads.json`,
        JSON.stringify(
          {
            schema: WORKLOAD_SCHEMA,
            host: {
              kind: target,
              driver: "wasm-opfs",
              startedAt,
              endedAt: Temporal.Now.instant().toString(),
              commit: build.commit,
              branch: build.branch,
              dirty: build.dirty,
            },
            parameters: { profiles, scale },
            results,
          },
          null,
          2,
        ),
      );
    },
  };
}
