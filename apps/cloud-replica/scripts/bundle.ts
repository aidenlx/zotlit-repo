import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative } from "node:path";
import type { Rolldown } from "vite";
import { build } from "vite";

import { readTokenizerVersion } from "@zotlit/search-tokenizer/pack-pins.ts";

const require = createRequire(import.meta.url);
const APP = join(import.meta.dirname, "..");
const REPOSITORY = join(APP, "../..");

export interface WorkerModule {
  readonly type: "esm" | "wasm";
  readonly contents: string | Uint8Array<ArrayBuffer>;
}

export interface WorkerBundle {
  readonly mainModule: string;
  readonly modules: Readonly<Record<string, WorkerModule>>;
}

export function buildFacts() {
  return {
    commit: execFileSync("git", ["rev-parse", "HEAD"], { cwd: APP })
      .toString()
      .trim(),
    pluginVersion: (
      JSON.parse(
        readFileSync(join(REPOSITORY, "apps/obsidian/package.json"), "utf8"),
      ) as { version: string }
    ).version,
    tokenizerVersion: readTokenizerVersion(),
  };
}

export async function bundleWorker(entry: string): Promise<WorkerBundle> {
  const result = (await build({
    configFile: false,
    logLevel: "warn",
    define: { __CLOUD_REPLICA_BUILD__: JSON.stringify(buildFacts()) },
    resolve: {
      alias: [
        {
          find: /^@sqlite\.org\/sqlite-wasm$/,
          replacement: join(
            dirname(require.resolve("@sqlite.org/sqlite-wasm")),
            "index.mjs",
          ),
        },
      ],
    },
    build: {
      write: false,
      minify: false,
      target: "es2024",
      modulePreload: false,
      rolldownOptions: {
        input: entry,
        external: [/\.wasm$/, /^node:/, /^cloudflare:/],
        preserveEntrySignatures: "strict",
        output: { format: "es", entryFileNames: "worker.mjs" },
      },
    },
  })) as Rolldown.RolldownOutput;
  const [worker] = result.output;
  const from = dirname(entry);
  const mainModule = relative(REPOSITORY, join(from, "worker.mjs"));
  const modules: Record<string, WorkerModule> = {
    [mainModule]: { type: "esm", contents: worker.code },
  };
  for (const specifier of worker.imports.filter((name) =>
    name.endsWith(".wasm"),
  ))
    modules[relative(REPOSITORY, join(from, specifier))] = {
      type: "wasm",
      contents: new Uint8Array(
        readFileSync(
          specifier.startsWith(".")
            ? join(from, specifier)
            : require.resolve(specifier),
        ),
      ),
    };
  return { mainModule, modules };
}

if (import.meta.main) {
  const bundle = await bundleWorker(join(APP, "src/index.ts"));
  const dist = join(APP, "dist");
  for (const [name, { contents }] of Object.entries(bundle.modules)) {
    const path = join(dist, relative(dirname(bundle.mainModule), name));
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents);
  }
}
