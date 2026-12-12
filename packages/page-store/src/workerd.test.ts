import { Miniflare } from "miniflare";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import type { Rolldown } from "vite";
import { build } from "vite";
import { afterAll, describe, expect, it } from "vitest";

import type {
  BuildOutcome,
  CaseOutcome,
  CrashState,
  SideFileState,
  WalState,
} from "./__fixtures__/workerd/worker.ts";

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL("..", import.meta.url));
const packages = join(root, "..");
const fixtures = join(root, "src/__fixtures__/workerd");
const sqliteWasm = dirname(require.resolve("@sqlite.org/sqlite-wasm"));
const engineFile = join(fixtures, "sqlite3.wasm");

async function bundleWorker(): Promise<Rolldown.OutputChunk> {
  const { output } = (await build({
    configFile: false,
    logLevel: "warn",
    resolve: {
      alias: [
        { find: /^vitest$/, replacement: join(fixtures, "vitest.ts") },
        {
          find: /^@sqlite\.org\/sqlite-wasm$/,
          replacement: join(sqliteWasm, "index.mjs"),
        },
      ],
    },
    build: {
      write: false,
      minify: false,
      target: "es2024",
      modulePreload: false,
      rolldownOptions: {
        input: join(fixtures, "worker.ts"),
        external: [/\.wasm$/, /^node:/],
        preserveEntrySignatures: "strict",
        output: { format: "es", entryFileNames: "worker.mjs" },
      },
    },
  })) as Rolldown.RolldownOutput;
  return output[0];
}

async function startWorker(): Promise<Miniflare> {
  const worker = await bundleWorker();
  const main = relative(packages, join(fixtures, "worker.mjs"));
  const wasm = worker.imports
    .filter((specifier) => specifier.endsWith(".wasm"))
    .map((specifier) => join(fixtures, specifier));
  const miniflare = new Miniflare({
    workers: [
      {
        config: {
          name: "page-store",
          manifest: {
            mainModule: main,
            modules: {
              [main]: { type: "esm", contents: worker.code },
              ...Object.fromEntries(
                wasm.map((path) => [
                  relative(packages, path),
                  {
                    type: "wasm" as const,
                    contents: readFileSync(
                      path === engineFile
                        ? require.resolve("@sqlite.org/sqlite-wasm/sqlite3.wasm")
                        : path,
                    ),
                  },
                ]),
              ),
            },
          },
          compatibilityDate: "2026-12-01",
          compatibilityFlags: ["nodejs_compat"],
          env: {
            PAGES: {
              type: "durable-object",
              worker: "page-store",
              exportName: "PageStoreObject",
            },
          },
          exports: {
            PageStoreObject: { type: "durable-object", storage: "sqlite" },
          },
        },
      },
    ],
  });
  await miniflare.ready;
  return miniflare;
}

const miniflare = await startWorker();
afterAll(() => miniflare.dispose());

async function call<T>(path: string): Promise<T> {
  const response = await miniflare.dispatchFetch(`http://workerd${path}`);
  const body = (await response.json()) as T & { error?: string };
  if (body.error) throw new Error(body.error);
  return body;
}

const { outcomes } = await call<{ outcomes: CaseOutcome[] }>(
  "/conformance?object=conformance",
);

describe("the engine on the page store in a Durable Object", () => {
  it.each(outcomes)("$name", ({ outcome, error }) => {
    expect(error).toBeUndefined();
    expect(outcome).toBe("passed");
  });

  it("keeps the last commit and an intact file when the object stops in the middle of a commit", async () => {
    const committed = await call<CrashState>("/commit?object=crash");
    expect(committed).toMatchObject({ notes: 3000, integrity: "ok" });

    const stopped = await miniflare.dispatchFetch(
      "http://workerd/commit?object=crash&abortAfter=3",
    );
    expect(stopped.ok).toBe(false);

    const after = await call<CrashState>("/state?object=crash");
    expect(after.instance).not.toBe(committed.instance);
    expect(after).toMatchObject({ notes: 3000, integrity: "ok" });
  });

  it("keeps the last commit, an intact file and no staged row when the object stops at a staged write or a chunk write of a commit above the spill limit", async () => {
    const probe = await call<CrashState>(
      "/commit?object=spill-probe&spillBytes=65536",
    );
    const second = await call<CrashState>(
      "/commit?object=spill-probe&spillBytes=65536",
    );
    expect(second).toMatchObject({ notes: 6000, integrity: "ok" });
    const writes = second.writes ?? 0;
    expect(writes).toBeGreaterThan(probe.writes ?? 0);

    for (const abortAfter of [
      1,
      writes >> 2,
      writes >> 1,
      writes - 1,
      writes,
    ]) {
      const object = `spill-${abortAfter}`;
      const committed = await call<CrashState>(
        `/commit?object=${object}&spillBytes=65536`,
      );
      const stopped = await miniflare.dispatchFetch(
        `http://workerd/commit?object=${object}&spillBytes=65536&abortAfter=${abortAfter}`,
      );
      expect(stopped.ok).toBe(false);
      const after = await call<CrashState>(`/state?object=${object}`);
      expect(after.instance).not.toBe(committed.instance);
      expect(after).toMatchObject({
        notes: 3000,
        integrity: "ok",
        stagedRows: 0,
      });
    }
  });

  it("keeps the last commit and an intact file when a chunk write of a commit fails", async () => {
    const committed = await call<CrashState>("/commit?object=failure");
    expect(committed).toMatchObject({ notes: 3000, integrity: "ok" });

    const failed = await miniflare.dispatchFetch(
      "http://workerd/commit?object=failure&failAfter=3",
    );
    expect(await failed.text()).toContain("disk I/O error");
    await miniflare.dispatchFetch("http://workerd/abort?object=failure");

    const after = await call<CrashState>("/state?object=failure");
    expect(after.instance).not.toBe(committed.instance);
    expect(after).toMatchObject({ notes: 3000, integrity: "ok" });
  });

  it("refuses journal_mode = wa with locking_mode = exclusive, and keeps the commits after it over a restart", async () => {
    const written = await call<WalState>("/wal?object=wal");
    expect(written.walRefusal).toContain(
      "the page store does not hold a WAL file",
    );
    expect(written.notes).toBe(3000);
    await miniflare.dispatchFetch("http://workerd/abort?object=wal");

    const after = await call<CrashState>("/state?object=wal");
    expect(after.instance).not.toBe(written.instance);
    expect(after).toMatchObject({ notes: 3000, integrity: "ok" });
  });

  it("refuses to attach a file named like the WAL file of a database, and keeps the commits of that database over a restart", async () => {
    const written = await call<SideFileState>("/side-file?object=side-file");
    expect(written.attachError).toContain("unable to open database");
    expect(written.notes).toBe(500);
    await miniflare.dispatchFetch("http://workerd/abort?object=side-file");

    const after = await call<CrashState>("/state?object=side-file");
    expect(after.instance).not.toBe(written.instance);
    expect(after).toMatchObject({ notes: 500, integrity: "ok" });
  });

  it("writes one row for each chunk that a commit changes, and no index row, in the first build of a replica", async ({
    annotate,
  }) => {
    const outcome = await call<BuildOutcome>("/build?object=build");
    await annotate(
      JSON.stringify({
        ...outcome,
        fileChunks: Math.ceil(outcome.fileBytes / (16 * 1024)),
        storedToFile: outcome.storedBytes / outcome.fileBytes,
      }),
    );
    expect(outcome.rowsWritten).toBe(
      outcome.writes.chunks + outcome.writes.facts,
    );
    expect(outcome.writes.repeatedInCommit).toBe(0);
    expect(outcome.writes.newChunks).toBe(outcome.chunkRows);
    expect(outcome.writes.facts).toBeLessThanOrEqual(outcome.transactions);
  }, 60_000);
});
