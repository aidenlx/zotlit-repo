import { createHash } from "node:crypto";
import { resolve } from "node:path";
import type { Plugin } from "vite";
import { build } from "vite";

import { sqlPlugin } from "@zotlit/config/sql-module";
import { checkBundleRuntime } from "@zotlit/scripts/bundle-gate";
import { RUNTIMES } from "@zotlit/scripts/runtime-table";
import { floorSyntax } from "@zotlit/scripts/shell/floor-syntax";

import packageJson from "../../package.json" with { type: "json" };
import { MOBILE_FLOOR_TARGETS } from "../floor-targets.ts";
import { rendererSqlCheck } from "../renderer-sql-check.ts";

export function benchmarkBundle(root: string): Plugin {
  const id = "virtual:replica-benchmark-digest";
  const resolved = `\0${id}`;
  return {
    name: "replica-benchmark-bundle",
    resolveId(source) {
      if (source === id) return resolved;
    },
    async load(source) {
      if (source !== resolved) return;
      const result = await build({
        root,
        configFile: false,
        define: { __PLUGIN_ID__: JSON.stringify(packageJson.obsidian.id) },
        plugins: [sqlPlugin(), floorSyntax(), rendererSqlCheck(root)],
        build: {
          write: false,
          target: MOBILE_FLOOR_TARGETS,
          lib: {
            entry: resolve(root, "bench/replica-benchmark/run.ts"),
            formats: ["es"],
          },
          rolldownOptions: { output: { codeSplitting: false } },
        },
      });
      const output = Array.isArray(result) ? result[0] : result;
      if (!output || !("output" in output))
        throw new Error("No benchmark bundle");
      const chunk = output.output[0];
      if (
        chunk.type !== "chunk" ||
        chunk.imports.length > 0 ||
        chunk.dynamicImports.length > 0
      )
        throw new Error(
          "The benchmark must be a self-contained renderer module",
        );
      const report = checkBundleRuntime(
        "benchmark",
        { file: "benchmark.mjs", code: chunk.code },
        RUNTIMES.mobileRenderer,
      );
      if (report.failures.length > 0) this.error(report.failures.join("\n"));
      for (const path of Object.keys(chunk.modules)) this.addWatchFile(path);
      this.emitFile({
        type: "asset",
        fileName: "benchmark.mjs",
        source: chunk.code,
      });
      return `export default ${JSON.stringify(createHash("sha256").update(chunk.code).digest("hex"))}`;
    },
  };
}
