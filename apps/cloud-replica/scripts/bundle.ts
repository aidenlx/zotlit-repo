import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, isAbsolute, join } from "node:path";
import type { Rolldown } from "vite";
import { build } from "vite";

import { readTokenizerVersion } from "@zotlit/search-tokenizer/pack-pins.ts";

const require = createRequire(import.meta.url);
export const APP = join(import.meta.dirname, "..");
export const REPOSITORY = join(APP, "../..");

/** The compatibility of the Worker script. `fetch_redirect_error` lets effect's fetch client send `redirect: "error"`. */
export const COMPATIBILITY = {
  compatibilityDate: "2026-12-01",
  compatibilityFlags: ["nodejs_compat", "fetch_redirect_error"],
};

const MAIN_MODULE = "worker.mjs";

export interface WorkerModule {
  readonly type: "esm" | "wasm";
  readonly contents: string | Uint8Array<ArrayBuffer>;
}

export interface WorkerBundle {
  readonly mainModule: string;
  readonly modules: Readonly<Record<string, WorkerModule>>;
  /** The absolute path of each file that the modules hold: each bundled module and each WebAssembly module. */
  readonly sources: readonly string[];
  readonly exports: readonly string[];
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
  const wasm = new Map<string, string>();
  const wasmModule = (id: string) => {
    const file = isAbsolute(id) ? id : require.resolve(id);
    const name = basename(file);
    if ((wasm.get(name) ?? file) !== file)
      throw new Error(
        `The Worker imports two WebAssembly modules named ${name}: ${wasm.get(name)} and ${file}. Rename one of them.`,
      );
    wasm.set(name, file);
    return `./${name}`;
  };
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
        output: {
          format: "es",
          entryFileNames: MAIN_MODULE,
          paths: (id) => (id.endsWith(".wasm") ? wasmModule(id) : id),
        },
      },
    },
  })) as Rolldown.RolldownOutput;
  const [worker] = result.output;
  return {
    mainModule: MAIN_MODULE,
    modules: {
      [MAIN_MODULE]: { type: "esm", contents: worker.code },
      ...Object.fromEntries(
        [...wasm].map(([name, file]) => [
          name,
          { type: "wasm", contents: new Uint8Array(readFileSync(file)) },
        ]),
      ),
    },
    sources: [
      ...worker.moduleIds.filter((id) => !id.startsWith("\0")),
      ...wasm.values(),
    ],
    exports: worker.exports,
  };
}

if (import.meta.main) {
  const bundle = await bundleWorker(join(APP, "src/index.ts"));
  const dist = join(APP, "dist");
  mkdirSync(dist, { recursive: true });
  for (const [name, { contents }] of Object.entries(bundle.modules))
    writeFileSync(join(dist, name), contents);
}
