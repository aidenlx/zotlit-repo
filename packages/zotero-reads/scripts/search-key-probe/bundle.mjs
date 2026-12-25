import { cpSync, copyFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

// Bundles the worker of the probe from the source of one worktree. Usage: node bundle.mjs <repo root> <out dir> [engine.wasm]
import { args, print } from "./script.ts";

const [rootPath, outPath, engineFile] = args("<root> <out> [engine]");

const root = resolve(rootPath);
const out = resolve(outPath);
const require = createRequire(join(root, "packages/zotero-reads/package.json"));
const { build } = await import(pathToFileURL(require.resolve("vite")).href);
const { sqlPlugin } = await import(
  pathToFileURL(join(root, "packages/config/sql-module.ts")).href
);
const { buildConstants } = await import(
  pathToFileURL(join(root, "packages/config/vitest.ts")).href
).catch(() => ({ buildConstants: {} }));
const here = join(root, "packages/zotero-reads/scripts/search-key-probe");
if (here !== import.meta.dirname)
  cpSync(import.meta.dirname, here, { recursive: true });
mkdirSync(out, { recursive: true });
await build({
  root: join(root, "packages/zotero-reads"),
  configFile: false,
  logLevel: "warn",
  define: { ...buildConstants, "process.env.NODE_ENV": '"production"' },
  plugins: [sqlPlugin()],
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
    outDir: out,
    emptyOutDir: true,
    minify: true,
    target: "esnext",
    lib: {
      entry: join(here, "bench.worker.ts"),
      formats: ["es"],
      fileName: () => "worker.js",
    },
  },
});
copyFileSync(
  engineFile ??
    join(root, "packages/search-tokenizer/libraries/sqlite-engine.wasm"),
  join(out, "engine.wasm"),
);
print("bundled", out);
