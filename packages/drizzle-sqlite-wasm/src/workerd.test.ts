import { Miniflare } from "miniflare";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import type { Rolldown } from "vite";
import { build } from "vite";
import { afterAll, describe, expect, it } from "vitest";

import type { CaseOutcome } from "./__fixtures__/workerd/worker.ts";

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL("..", import.meta.url));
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
  const wasm = worker.imports
    .filter((specifier) => specifier.endsWith(".wasm"))
    .map((specifier) => join(fixtures, specifier));
  const miniflare = new Miniflare({
    workers: [
      {
        config: {
          name: "drizzle-sqlite-wasm",
          manifest: {
            mainModule: relative(root, join(fixtures, "worker.mjs")),
            modules: {
              [relative(root, join(fixtures, "worker.mjs"))]: {
                type: "esm",
                contents: worker.code,
              },
              ...Object.fromEntries(
                wasm.map((path) => [
                  relative(root, path),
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

const { outcomes } = await call<{ outcomes: CaseOutcome[] }>("/conformance");

describe("the engine in workerd on custom storage", () => {
  it.each(outcomes)("$name", ({ outcome, error }) => {
    expect(error).toBeUndefined();
    expect(outcome).toBe("passed");
  });
});
