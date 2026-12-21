import { cp, mkdir, open, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { CitationLookupObservation } from "@zotlit/citations/obsidian/citation-index/lookup-service.ts";
import { RESOURCE_PACK_ID } from "@zotlit/plugin-services/core/managed-binary/resource-pack.ts";
import {
  buildFixture,
  discardFixture,
  getFixtureLayout,
  ITEMS,
} from "@zotlit/scripts/fixture";
import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";

import { prepareRunWindow } from "./background-throttling.ts";
import { obRun, obRunUntil } from "./obsidian-cli.ts";
import { cli, waitFor } from "./obsidian-cli.ts";
import { checkPerformanceBudgets } from "./performance-mode.ts";
import { registerRunVaultGuard } from "./run-vault-guard.ts";
import {
  clearVault,
  e2eVaultDir,
  installWithoutEnabling,
  isObsidianReachable,
  vaultScript,
} from "./vault-script.ts";
import { measureWorkerHeap } from "./worker-heap.ts";
import { measureWorkerResponsiveness } from "./worker-responsiveness.ts";

const workspaceRoot = await getWorkspaceRoot(import.meta.dirname);
const fixture = getFixtureLayout(
  join(workspaceRoot, ".scratch", "e2e-citation-index-fixture"),
);
const vaultPath = e2eVaultDir(workspaceRoot, "citation-index-vault");
const pluginBundleDir = join(workspaceRoot, "apps", "obsidian", "dist-dev");
const runVaultScript = vaultScript(workspaceRoot, fixture.root);
const reachable = await isObsidianReachable(workspaceRoot);
const item = ITEMS.find(({ itemID }) => itemID === 1)!;
const RENDERER_BUDGET = { p99Ms: 16, maxMs: 32 };
const INTERACTIVE_MAX_MS = 100;
const WORKER_TIMER_MAX_MS = 250;

interface RefreshEvidence {
  gaps: number[];
  readMs: number[];
  citationReadMs: number[];
  readsDuringRefresh: number;
  readsCorrect: boolean;
  heldThroughout: boolean;
  sameRevision: boolean;
  citekey: string;
  unique: boolean;
  unrequested: boolean;
}

interface RestoreAnswer {
  title: string | null;
  index: string;
  reads: string;
  error: string | null;
}

async function preserveFixture(vaultId: string): Promise<AsyncDisposableStack> {
  await using cleanup = new AsyncDisposableStack();
  const path = `${fixture.databasePath}.before-test`;
  cleanup.defer(() => rm(path, { force: true }));
  {
    using source = new DatabaseSync(fixture.databasePath, { readOnly: true });
    await backup(source, path);
  }
  cleanup.defer(async () => {
    // Write the saved bytes into the same file. A copy over the file makes a
    // new file for the search index, and the index then builds again from
    // zero, which can take longer than the test limit on a slow runner.
    {
      await using target = await open(fixture.databasePath, "r+");
      await target.truncate(0);
      await target.writeFile(await readFile(path));
    }
    await obRun(
      vaultId,
      async ({ zotlit }) => {
        return await zotlit.services.bridge
          .runPromise(zotlit.services.zoteroReads.refresh)
          .then(() => true);
      },
      undefined,
      { timeoutMs: 120000 },
    );
    // Each change of the answer goes to the log, because the test limit can
    // end the run before this wait ends.
    let last: RestoreAnswer | null = null;
    const restored = await waitFor(async () => {
      const answer = await obRun(
        vaultId,
        async ({ zotlit }, { itemKey }) => {
          const s = zotlit.services;
          const hits = await s.itemLookup.search(itemKey, { limit: 1 });
          const { state, error } = s.bridge.runSync(s.zoteroReads.current);
          return {
            title:
              (hits[0] && "title" in hits[0].item.fields
                ? hits[0].item.fields.title
                : undefined) ?? null,
            index: JSON.stringify(s.itemLookup.state()),
            reads: state,
            error: error?.message ?? null,
          };
        },
        { itemKey: item.key },
      );
      if (JSON.stringify(answer) !== JSON.stringify(last))
        console.info("Search after the restore of the fixture database", {
          ...answer,
        });
      last = answer;
      return answer.title === item.title;
    }, 240);
    expect(
      restored,
      `the search to give the title of the restored fixture database (last answer: ${JSON.stringify(last)})`,
    ).toBe(true);
  });
  return cleanup.move();
}

async function pauseAutoRefresh(vaultId: string): Promise<AsyncDisposable> {
  const saved = await obRun(vaultId, ({ zotlit }) => {
    const { bridge, settings } = zotlit.services;
    const enabled = bridge.runSync(settings.current)["zotero.auto-refresh"];
    bridge.runSync(settings.update({ "zotero.auto-refresh": false }));
    return enabled;
  });
  await using cleanup = new AsyncDisposableStack();
  cleanup.defer(() =>
    obRun(
      vaultId,
      ({ zotlit }, { enabled }) => {
        const { bridge, settings } = zotlit.services;
        bridge.runSync(settings.update({ "zotero.auto-refresh": enabled }));
      },
      { enabled: saved },
    ),
  );
  await obRun(
    vaultId,
    async ({ zotlit }) => {
      const { bridge, zoteroReads } = zotlit.services;
      // SourceIdentity waits until the worker has the new setting. The refresh then ends each refresh that the watcher queued before.
      await bridge.runPromise(zoteroReads.reads.SourceIdentity({}));
      await bridge.runPromise(zoteroReads.refresh);
    },
    undefined,
    { timeoutMs: 120000 },
  );
  return cleanup.move();
}

describe.skipIf(!reachable)("Citation Index renderer responsiveness", () => {
  let vaultId = "";
  registerRunVaultGuard(() => vaultId, { leftovers: false });

  beforeAll(async () => {
    await clearVault(runVaultScript, vaultPath);
    await mkdir(join(vaultPath, ".obsidian", "plugins", "zotlit"), {
      recursive: true,
    });
    await cp(
      pluginBundleDir,
      join(vaultPath, ".obsidian", "plugins", "zotlit"),
      {
        recursive: true,
      },
    );
    const created = await runVaultScript([
      "create",
      vaultPath,
      "--plugins=zotlit",
      await installWithoutEnabling(workspaceRoot, vaultPath, RESOURCE_PACK_ID),
    ]);
    vaultId = created.stdout.trim().split("\n")[0]!.trim();
    await prepareRunWindow(vaultId);
    await cli([`vault=${vaultId}`, "plugin:disable", "id=zotlit"]);
    await buildFixture(fixture, {
      stressItemCount: 100_000 - ITEMS.length,
      stressSparseLibraryID: 2,
      plugins: [{ id: "zotlit", bundleDir: pluginBundleDir }],
      linkedAttachmentVaultDir: vaultPath,
    });
    await cli([`vault=${vaultId}`, "plugin:enable", "id=zotlit"]);
    expect(
      await waitFor(async () => {
        const answer = await obRun(
          vaultId,
          async ({ zotlit }, { itemTitle, expectedItemId }) => {
            return await zotlit.services.itemLookup
              .search(itemTitle, { limit: 1 })
              .then((hits) => String(hits[0]?.item.itemID === expectedItemId));
          },
          { itemTitle: item.title, expectedItemId: item.itemID },
        ).catch(() => "");
        return answer === "true";
      }, 240),
    ).toBe(true);
    await obRun(
      vaultId,
      async ({ zotlit }) => {
        const s = zotlit.services;
        await s.itemLookup.search("", { limit: 1 });
        await s.bridge.runPromise(s.citationLookup.read({}));
      },
      undefined,
      { timeoutMs: 120000 },
    );
  }, 600_000);

  afterAll(async () => {
    await runVaultScript(["remove", vaultPath, "--purge"]);
    await discardFixture(fixture);
  }, 120_000);

  it("keeps requested answers and interactive reads responsive while refreshing 100,000 Items", async () => {
    const { value: evidence, workerHeap } = await measureWorkerHeap(
      vaultId,
      async () => {
        const evidence: RefreshEvidence[] = [];
        for (let round = 0; round < 3; round += 1) {
          evidence.push(
            (await obRun(
              vaultId,
              async (
                { zotlit },
                { itemKey, citationKey, itemTitle, expectedItemId },
              ) => {
                const s = zotlit.services,
                  lookup = s.citationLookup;
                const gaps: number[] = [],
                  readMs: number[] = [],
                  citationReadMs: number[] = [];
                const key = itemKey,
                  expected = citationKey;
                const request = { citekeys: [expected], indexedKeys: [key] };
                const held = await s.bridge.runPromise(lookup.read(request));
                const first = Promise.withResolvers<void>();
                let projection: CitationLookupObservation | undefined;
                projection = s.bridge.runSync(
                  lookup.observe(() => {
                    if (projection?.current) first.resolve();
                  }),
                );
                using _disposeProjection = projection;
                projection.set(request);
                await first.promise;
                let previous = performance.mark("citation-refresh-frame"),
                  heldThroughout = true;
                using cleanup = new DisposableStack();
                const changed = Promise.withResolvers<void>();
                cleanup.defer(
                  s.bridge.subscribe(s.zoteroReads.events, (event) => {
                    if (event._tag === "changed") changed.resolve();
                  }),
                );
                const sample = () => {
                  gaps.push(
                    performance.measure("citation-refresh-frame-gap", {
                      start: previous.startTime,
                    }).duration,
                  );
                  performance.clearMarks("citation-refresh-frame");
                  performance.clearMeasures("citation-refresh-frame-gap");
                  previous = performance.mark("citation-refresh-frame");
                  heldThroughout &&=
                    projection.current?.value.citekeyOf(key) === expected;
                };
                cleanup.adopt(setInterval(sample, 4), clearInterval);
                let refreshing = true,
                  readsDuringRefresh = 0,
                  readsCorrect = true;
                const refresh = (async () => {
                  await s.bridge.runPromise(s.zoteroReads.refresh);
                  await changed.promise;
                  return await s.bridge.runPromise(lookup.read(request));
                })().finally(() => {
                  refreshing = false;
                });
                const reads = (async () => {
                  do {
                    const started = performance.mark(
                      "citation-refresh-interactive-search",
                    );
                    const hits = await s.itemLookup.search(itemTitle, {
                      limit: 1,
                    });
                    readMs.push(
                      performance.measure(
                        "citation-refresh-interactive-search-duration",
                        { start: started.startTime },
                      ).duration,
                    );
                    performance.clearMarks(
                      "citation-refresh-interactive-search",
                    );
                    performance.clearMeasures(
                      "citation-refresh-interactive-search-duration",
                    );
                    readsCorrect &&=
                      hits.length === 1 &&
                      hits[0]!.item.itemID === expectedItemId &&
                      ("title" in hits[0]!.item.fields
                        ? hits[0]!.item.fields.title
                        : undefined) === itemTitle;
                    if (refreshing) readsDuringRefresh++;
                  } while (refreshing);
                })();
                const citationReads = (async () => {
                  do {
                    const started = performance.mark("citation-refresh-lookup");
                    await s.bridge.runPromise(lookup.read(request));
                    citationReadMs.push(
                      performance.measure("citation-refresh-lookup-duration", {
                        start: started.startTime,
                      }).duration,
                    );
                    performance.clearMarks("citation-refresh-lookup");
                    performance.clearMeasures(
                      "citation-refresh-lookup-duration",
                    );
                    await new Promise((resolve) => setTimeout(resolve, 0));
                  } while (refreshing);
                })();
                const [fresh] = await Promise.all([
                  refresh,
                  reads,
                  citationReads,
                ]);
                sample();
                const unrequested = (
                  [
                    [
                      "unrequested-probe-key",
                      () => fresh.resolve("unrequested-probe-key"),
                    ],
                    ["UNREQUESTED", () => fresh.citekeyOf("UNREQUESTED")],
                  ] as const
                ).every(([key, read]) => {
                  try {
                    read();
                    return false;
                  } catch (error) {
                    return (
                      error instanceof Error && error.message.includes(key)
                    );
                  }
                });
                return {
                  gaps,
                  readMs,
                  citationReadMs,
                  readsDuringRefresh,
                  readsCorrect,
                  heldThroughout,
                  sameRevision: fresh.revision === held.revision,
                  citekey: fresh.citekeyOf(key),
                  unique: fresh.resolve(expected).kind === "unique",
                  unrequested,
                };
              },
              {
                itemKey: item.key,
                citationKey: item.citationKey!,
                itemTitle: item.title,
                expectedItemId: item.itemID,
              },
              { timeoutMs: 120000 },
            )) as RefreshEvidence,
          );
        }
        return evidence;
      },
    );
    const gaps = evidence.flatMap(({ gaps }) => gaps).toSorted((a, b) => a - b);
    const p99 = gaps[Math.ceil(gaps.length * 0.99) - 1]!;
    const maximum = gaps.at(-1)!;
    const readMs = evidence
      .flatMap(({ readMs }) => readMs)
      .toSorted((a, b) => a - b);
    const readP99 = readMs[Math.ceil(readMs.length * 0.99) - 1]!;
    const readMaximum = readMs.at(-1)!;
    const citationReadMs = evidence
      .flatMap(({ citationReadMs }) => citationReadMs)
      .toSorted((a, b) => a - b);
    console.info("Citation Index refresh, 100,000 Items", {
      renderer: { p99, maximum },
      interactive: {
        p99: readP99,
        maximum: readMaximum,
        samples: readMs.length,
      },
      citationLookup: {
        p99: citationReadMs[Math.ceil(citationReadMs.length * 0.99) - 1]!,
        maximum: citationReadMs.at(-1)!,
        samples: citationReadMs.length,
      },
      workerHeap,
      readsDuringRefresh: evidence.map(
        ({ readsDuringRefresh }) => readsDuringRefresh,
      ),
    });
    expect(gaps.length).toBeGreaterThan(0);
    expect(readMs.length).toBeGreaterThan(0);
    expect(evidence.every(({ readsCorrect }) => readsCorrect)).toBe(true);
    expect(
      evidence.every(({ readsDuringRefresh }) => readsDuringRefresh > 0),
    ).toBe(true);
    expect(evidence.every(({ heldThroughout }) => heldThroughout)).toBe(true);
    expect(evidence.every(({ sameRevision }) => sameRevision)).toBe(true);
    expect(
      evidence.every(({ unique, unrequested }) => unique && unrequested),
    ).toBe(true);
    expect(evidence.map(({ citekey }) => citekey)).toEqual([
      item.citationKey!,
      item.citationKey!,
      item.citationKey!,
    ]);
    checkPerformanceBudgets(() => {
      expect(readMaximum).toBeLessThanOrEqual(INTERACTIVE_MAX_MS);
      expect(p99).toBeLessThanOrEqual(RENDERER_BUDGET.p99Ms);
      expect(maximum).toBeLessThanOrEqual(RENDERER_BUDGET.maxMs);
    });
  }, 120_000);

  it("serves searches and worker tasks while changed Items rebuild the 100,000-Item index", async () => {
    await using _source = await preserveFixture(vaultId);
    const { value: rounds, gaps } = await measureWorkerResponsiveness(
      vaultId,
      async () => {
        const rounds: {
          maximum: number;
          samples: number;
          correct: boolean;
          fresh: boolean;
        }[] = [];
        for (let round = 1; round <= 3; round++) {
          const title = `Updated Item search regression ${round}`;
          {
            using sqlite = new DatabaseSync(fixture.databasePath);
            sqlite.exec("BEGIN IMMEDIATE");
            sqlite
              .prepare(`UPDATE itemDataValues SET value = ? WHERE valueID = (
              SELECT itemData.valueID FROM itemData JOIN fields USING (fieldID)
              WHERE itemID = ? AND fieldName = 'title'
            )`)
              .run(title, item.itemID);
            sqlite
              .prepare("UPDATE items SET dateModified = ? WHERE itemID = ?")
              .run(`2030-01-01 00:00:0${round}`, item.itemID);
            sqlite.exec("COMMIT");
          }
          rounds.push(
            await obRun(
              vaultId,
              async (
                { zotlit },
                { itemKey, expectedItemId, expectedTitle },
              ) => {
                const s = zotlit.services;
                using cleanup = new DisposableStack();
                const changed = Promise.withResolvers<void>();
                cleanup.defer(
                  s.bridge.subscribe(s.zoteroReads.events, (event) => {
                    if (event._tag === "changed") changed.resolve();
                  }),
                );
                cleanup.adopt(
                  setTimeout(
                    () => changed.reject(Error("Changed push did not publish")),
                    60000,
                  ),
                  clearTimeout,
                );
                let refreshed = false,
                  maximum = 0,
                  samples = 0,
                  correct = true,
                  fresh = false;
                const settled = changed.promise.then(() => {
                  refreshed = true;
                });
                s.bridge.runAndForget(s.zoteroReads.refresh);
                const deadline = AbortSignal.timeout(60_000);
                do {
                  const start = performance.mark("changed-item-search");
                  const hits = await s.itemLookup.search(itemKey, {
                    limit: 1,
                  });
                  maximum = Math.max(
                    maximum,
                    performance.measure("changed-item-search-duration", {
                      start: start.startTime,
                    }).duration,
                  );
                  performance.clearMarks("changed-item-search");
                  performance.clearMeasures("changed-item-search-duration");
                  samples++;
                  correct &&=
                    hits.length === 1 &&
                    hits[0]!.item.itemID === expectedItemId;
                  fresh =
                    (hits[0] && "title" in hits[0].item.fields
                      ? "title" in hits[0].item.fields
                        ? hits[0].item.fields.title
                        : undefined
                      : undefined) === expectedTitle;
                  await new Promise((resolve) => setTimeout(resolve, 50));
                } while ((!refreshed || !fresh) && !deadline.aborted);
                await settled;
                return { maximum, samples, correct, fresh };
              },
              {
                itemKey: item.key,
                expectedItemId: item.itemID,
                expectedTitle: title,
              },
              { timeoutMs: 120000 },
            ),
          );
        }
        return rounds;
      },
    );
    console.info("Changed Item Index, 100,000 Items", {
      rounds,
      workerTimerMaximum: Math.max(...gaps),
    });
    expect(
      rounds.every(
        ({ correct, fresh, samples }) => correct && fresh && samples > 1,
      ),
    ).toBe(true);
    expect(gaps.length).toBeGreaterThan(0);
    checkPerformanceBudgets(() => {
      expect(
        Math.max(...rounds.map(({ maximum }) => maximum)),
      ).toBeLessThanOrEqual(INTERACTIVE_MAX_MS);
      expect(Math.max(...gaps)).toBeLessThanOrEqual(WORKER_TIMER_MAX_MS);
    });
  }, 240_000);

  it("serves searches while counting and selecting all Items for batch actions", async () => {
    const expected = (() => {
      using sqlite = new DatabaseSync(fixture.databasePath, { readOnly: true });
      const rows = sqlite
        .prepare(`
        select items.itemID, items.libraryID from items
        join itemTypes using (itemTypeID) join libraries using (libraryID)
        where libraries.type in ('user', 'group')
          and itemTypes.typeName not in ('note', 'attachment', 'annotation')
          and items.itemID not in (select itemID from deletedItems)
        order by items.dateModified desc, items.key
      `)
        .all() as { itemID: number; libraryID: number }[];
      const libraries = new Map<
        number,
        { libraryID: number; count: number; checksum: number }
      >();
      for (const row of rows) {
        const library = libraries.get(row.libraryID) ?? {
          libraryID: row.libraryID,
          count: 0,
          checksum: 0,
        };
        library.count++;
        library.checksum = (library.checksum * 33 + row.itemID) >>> 0;
        libraries.set(row.libraryID, library);
      }
      return [...libraries.values()];
    })();
    const { value, gaps } = await measureWorkerResponsiveness(vaultId, () =>
      obRun(
        vaultId,
        async ({ zotlit }, { itemKey, expectedItemID, expected }) => {
          const s = zotlit.services;
          const rounds = [];
          for (let round = 0; round < 3; round++) {
            let done = false;
            const start = performance.mark("batch-connection-readout");
            const summary = s.bridge
              .runPromise(s.zoteroReads.reads.ConnectionReadout({}))
              .then((result) => ({
                ...result,
                ms: performance.measure("batch-connection-readout-duration", {
                  start: start.startTime,
                }).duration,
              }));
            const selection = Promise.all(
              expected.map(async (library) => {
                const ids = await s.bridge.runPromise(
                  s.zoteroReads.reads.ScopeItemIDs({
                    kind: "literature-items",
                    libraryID: library.libraryID,
                  }),
                );
                let checksum = 0;
                for (const id of ids ?? [])
                  checksum = (checksum * 33 + id) >>> 0;
                return (
                  ids?.length === library.count && checksum === library.checksum
                );
              }),
            );
            const settled = Promise.all([summary, selection]).finally(() => {
              done = true;
            });
            let maximum = 0,
              samples = 0,
              correct = true;
            do {
              const start = performance.mark("batch-item-search");
              const hits = await s.itemLookup.search(itemKey, { limit: 1 });
              maximum = Math.max(
                maximum,
                performance.measure("batch-item-search-duration", {
                  start: start.startTime,
                }).duration,
              );
              performance.clearMarks("batch-item-search");
              performance.clearMeasures("batch-item-search-duration");
              samples++;
              correct &&=
                hits.length === 1 && hits[0]!.item.itemID === expectedItemID;
              await new Promise((resolve) => setTimeout(resolve, 20));
            } while (!done);
            const [count, selections] = await settled;
            rounds.push({ maximum, samples, correct, count, selections });
          }
          return rounds;
        },
        { itemKey: item.key, expectedItemID: item.itemID, expected },
        { timeoutMs: 120000 },
      ),
    );
    console.info("Batch scope and count, 100,000 Items", {
      rounds: value,
      workerTimerMaximum: Math.max(...gaps),
    });
    expect(
      value.every(
        ({ correct, samples, selections }) =>
          correct && samples > 0 && selections.every(Boolean),
      ),
    ).toBe(true);
    expect(value.map(({ count }) => count.itemCount)).toEqual([
      100000, 100000, 100000,
    ]);
    expect(gaps.length).toBeGreaterThan(0);
    checkPerformanceBudgets(() => {
      expect(
        Math.max(...value.map(({ maximum }) => maximum)),
      ).toBeLessThanOrEqual(INTERACTIVE_MAX_MS);
      expect(
        Math.max(...value.map(({ count }) => count.ms)),
      ).toBeLessThanOrEqual(INTERACTIVE_MAX_MS);
      expect(Math.max(...gaps)).toBeLessThanOrEqual(WORKER_TIMER_MAX_MS);
    });
  }, 120_000);

  it("keeps the held search index when snapshot integrity validation fails", async () => {
    await using _autoRefresh = await pauseAutoRefresh(vaultId);
    await using _source = await preserveFixture(vaultId);
    {
      using sqlite = new DatabaseSync(fixture.databasePath, {
        defensive: false,
      });
      sqlite.exec(`
        CREATE TABLE integrity_probe (value INTEGER);
        INSERT INTO integrity_probe VALUES (NULL);
        PRAGMA writable_schema = ON;
        UPDATE sqlite_schema SET sql = 'CREATE TABLE integrity_probe (value INTEGER NOT NULL)'
          WHERE name = 'integrity_probe';
      `);
    }
    await obRun(
      vaultId,
      async ({ zotlit }) => {
        const s = zotlit.services;
        await s.bridge.runPromise(s.zoteroReads.refresh);
      },
      undefined,
      { timeoutMs: 120000 },
    );
    const answer = await obRunUntil(
      vaultId,
      async ({ zotlit }, { itemKey }) => {
        const s = zotlit.services;
        const { state, error } = s.bridge.runSync(s.zoteroReads.current);
        const hits = await s.itemLookup.search(itemKey, { limit: 1 });
        return {
          state,
          error: error?.message ?? null,
          itemID: hits[0]?.item.itemID ?? null,
        };
      },
      { itemKey: item.key },
      {
        ready: ({ state, itemID }) => state === "degraded" && itemID !== null,
        what: "the reads to degrade after the served clone fails its check",
      },
    );
    expect(answer).toEqual({
      state: "degraded",
      error: "SQLite rejected the database read snapshot",
      itemID: item.itemID,
    });
  }, 120_000);
});
