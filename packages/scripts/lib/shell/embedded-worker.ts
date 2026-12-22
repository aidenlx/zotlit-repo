import type { Runtime } from "#runtime-table";
import { builtinModules } from "node:module";
import { dirname, join } from "node:path";
import { constants, deflateRawSync } from "node:zlib";
import type { InlineConfig, Plugin } from "vite";
import { build, parseSync } from "vite";

import { sqlPlugin } from "@zotlit/config/sql-module";
import type { Floor } from "@zotlit/plugin-kernel/worker/fills.ts";

import type { FloorApiGate } from "./floor-apis.ts";
import { floorApis } from "./floor-apis.ts";
import { aboveFloorSyntax } from "./floor-syntax.ts";
import { checkLoads } from "./worker-loads.ts";
import { bundledNotice, isLegalComment } from "./worker-notices.ts";

import { checkFreeGlobals, checkRequires } from "#bundle-gate";
import { PLATFORM_MODULES } from "#runtime-table";

export interface EmbeddedWorkerOptions {
  id: string;
  /** The module that the text runs, or the modules of a Floor, as `from` resolves them. */
  entry: string | { readonly fills: Floor; readonly from: string };
  runtime: Runtime;
  form?: "string" | "deflated";
  notices?: { readonly fallbacks: string };
  /** Runs `entry` once `startAfterFill` of `start` has filled the scope from the script at `scriptUrlGlobal`. A root without it reads no global and no static that its runtime lacks. */
  fill?: { readonly start: string; readonly scriptUrlGlobal: string };
  floorApis?: FloorApiGate;
  config: Pick<InlineConfig, "define" | "resolve" | "mode" | "plugins"> & {
    minify: boolean;
    sourcemap: boolean | "inline";
    target: string | string[];
  };
}

const GENERATED_ENTRY = "embedded-worker-entry.js";

const importsOf = (modules: readonly string[]) =>
  modules.map((module) => `import ${JSON.stringify(module)};`).join("\n");

function entryOf({ entry, fill }: EmbeddedWorkerOptions): {
  readonly id: string;
  readonly plugins: readonly Plugin[];
} {
  if (typeof entry === "string" && !fill) return { id: entry, plugins: [] };
  const [from, code] =
    typeof entry === "string"
      ? [
          entry,
          `import { startAfterFill } from ${JSON.stringify(fill!.start)};
startAfterFill(() => import(${JSON.stringify(entry)}));`,
        ]
      : [entry.from, importsOf(Object.keys(entry.fills))];
  const id = join(dirname(from), GENERATED_ENTRY);
  return {
    id,
    plugins: [
      {
        name: "embedded-worker-entry",
        enforce: "pre",
        resolveId: (source) => (source === id ? id : null),
        load: (source) => (source === id ? code : null),
      },
    ],
  };
}

export function embeddedWorker(options: EmbeddedWorkerOptions): Plugin {
  const resolvedId = `\0${options.id}`;
  const { minify, sourcemap, target, ...shared } = options.config;
  const entry = entryOf(options);
  const root = typeof options.entry === "string" ? options.entry : options.id;
  return {
    name: "embedded-worker",
    resolveId(id) {
      return id === options.id ? resolvedId : null;
    },
    async load(id) {
      if (id !== resolvedId) return null;
      const result = await build({
        ...shared,
        plugins: [
          ...entry.plugins,
          sqlPlugin(),
          ...(shared.plugins ?? []),
          ...(options.floorApis ? [floorApis(options.floorApis)] : []),
        ],
        resolve: {
          ...shared.resolve,
          conditions: [...options.runtime.conditions],
        },
        configFile: false,
        logLevel: "warn",
        build: {
          write: false,
          reportCompressedSize: false,
          emptyOutDir: false,
          copyPublicDir: false,
          minify,
          sourcemap,
          target,
          lib: {
            entry: entry.id,
            formats: ["cjs"],
            fileName: () => "worker.js",
          },
          rolldownOptions: {
            external: [
              ...Object.entries(PLATFORM_MODULES)
                .filter(([, capability]) => capability !== "node")
                .map(([name]) => name),
              ...options.runtime.modules,
              ...builtinModules.flatMap((name) => [name, `node:${name}`]),
            ],
            output: {
              codeSplitting: false,
              strictExecutionOrder: true,
              comments: { legal: Boolean(options.notices), annotation: false },
            },
          },
        },
      });
      const outputs = Array.isArray(result) ? result : [result];
      const chunk = outputs
        .flatMap((output) => ("output" in output ? output.output : []))
        .find((item) => item.type === "chunk");
      if (!chunk) this.error(`The worker build of ${root} emitted no chunk`);
      const { program, comments } = parseSync("worker.js", chunk.code);
      const notice = options.notices
        ? await bundledNotice(
            chunk.moduleIds,
            comments,
            options.notices.fallbacks,
          )
        : { notice: "", failures: [] };
      const failures = [
        ...(options.runtime.modules.length > 0
          ? checkRequires("worker.js", chunk.code, options.runtime).failures
          : []),
        ...(typeof options.entry === "string" && !options.fill
          ? checkFreeGlobals("worker.js", chunk.code, options.runtime).map(
              (failure) =>
                `${failure}; give the root \`fill\` in its EmbeddedWorkerOptions, which starts it after the floor fill, or write the code without this API`,
            )
          : []),
        ...checkLoads(program, { runtime: options.runtime, ...options.fill }),
        ...aboveFloorSyntax(program),
        ...notice.failures,
      ];
      if (failures.length > 0) {
        this.error(
          `The worker bundle of ${root} breaks its runtime:\n${failures.join("\n")}`,
        );
      }
      for (const moduleId of chunk.moduleIds) {
        if (!moduleId.startsWith("\0") && !moduleId.endsWith(GENERATED_ENTRY))
          this.addWatchFile(moduleId);
      }
      let code = chunk.code;
      for (const comment of comments.filter(isLegalComment).toReversed())
        code = code.slice(0, comment.start) + code.slice(comment.end);
      const scoped = `${notice.notice}(() => {${code}\n})();\n`;
      if (options.form !== "deflated")
        return `export default ${JSON.stringify(scoped)};`;
      const deflated = deflateRawSync(scoped, {
        level: constants.Z_BEST_COMPRESSION,
        memLevel: 6,
      }).toString("base64");
      return `export default () => ${JSON.stringify(deflated)};`;
    },
  };
}
