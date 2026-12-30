import type { Runtime } from "#runtime-table";
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { builtinModules } from "node:module";
import { dirname, join } from "node:path";
import { constants, deflateRawSync } from "node:zlib";
import type { InlineConfig, Plugin, Rolldown } from "vite";
import { build, parseSync } from "vite";

import { sqlPlugin } from "@zotlit/config/sql-module";
import type { Floor } from "@zotlit/plugin-kernel/worker/fills.ts";
import type { PackScript } from "@zotlit/resource-pack/script.ts";

import {
  bundledNotice,
  bundledPackages,
  isLegalComment,
  missingNotices,
  noticeComment,
} from "./bundled-notices.ts";
import type { FloorApiGate } from "./floor-apis.ts";
import { floorApis } from "./floor-apis.ts";
import { aboveFloorSyntax } from "./floor-syntax.ts";
import { checkLoads } from "./worker-loads.ts";

import { checkFreeGlobals, checkRequires } from "#bundle-gate";
import { PLATFORM_MODULES } from "#runtime-table";

export interface EmbeddedWorkerOptions {
  id: string;
  /** The module that the text runs, or the modules of a Floor, as `from` resolves them. */
  entry: string | { readonly fills: Floor; readonly from: string };
  runtime: Runtime;
  /** `script`: a `PackScript`, inline, or with `pack` the Pack Entry that holds the text. */
  form?: "string" | "deflated" | "script";
  /** With `form: "script"`, the build writes `<name>.js` and its pin `<name>.json` to `dir`, at `version`. */
  pack?: ScriptPack;
  licenceManifest?: string;
  /** Runs `entry` once `startAfterFill` of `start` has filled the scope from the script at `scriptUrlGlobal`. A root without it reads no global and no static that its runtime lacks. */
  fill?: { readonly start: string; readonly scriptUrlGlobal: string };
  floorApis?: FloorApiGate;
  config: Pick<InlineConfig, "define" | "resolve" | "mode" | "plugins"> & {
    minify: boolean;
    sourcemap: boolean | "inline";
    target: string | string[];
  };
}

export interface ScriptPack {
  readonly dir: string;
  readonly version: string;
}

const EMBEDDED_MODULE_IDS = "zotlit-embedded-module-ids";

export const embeddedModuleIds = (
  module: Rolldown.ModuleInfo | null | undefined,
): readonly string[] =>
  (module?.meta[EMBEDDED_MODULE_IDS] as string[] | undefined) ?? [];

const GENERATED_ENTRY = "embedded-worker-entry.js";

export const packEntryName = (id: string): string =>
  id.replace(/^virtual:/u, "");

async function packScript(
  name: string,
  { text, pack }: { readonly text: string; readonly pack?: ScriptPack },
): Promise<PackScript> {
  if (!pack) return { kind: "inline", text };
  const bytes = new TextEncoder().encode(text);
  const pin = {
    version: pack.version,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
  await mkdir(pack.dir, { recursive: true });
  await writeFile(join(pack.dir, `${name}.js`), bytes);
  await writeFile(join(pack.dir, `${name}.json`), JSON.stringify(pin));
  return { kind: "pack", entry: { name, ...pin } };
}

const scriptModule = async (
  { id, pack }: { readonly id: string; readonly pack?: ScriptPack },
  text: string,
): Promise<string> =>
  `export default ${JSON.stringify(await packScript(packEntryName(id), { text, pack }))};`;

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

/** What `textOf` makes of the text of `file` as a `PackScript` at `id`: inline, or with `pack` the Pack Entry that holds it. */
export function packedFile(options: {
  readonly id: string;
  readonly file: string;
  readonly textOf: (source: string) => string;
  readonly pack: ScriptPack | undefined;
}): Plugin {
  const resolvedId = `\0${options.id}`;
  return {
    name: "packed-file",
    resolveId(id) {
      return id === options.id ? resolvedId : null;
    },
    async load(id) {
      if (id !== resolvedId) return null;
      this.addWatchFile(options.file);
      return scriptModule(
        options,
        options.textOf(await readFile(options.file, "utf8")),
      );
    },
  };
}

/** `virtual:language-packs`: a `PackScript` for each Language Pack in `dir`, by its locale. Its Pack Entry is `<plugin>-language-<locale>`, in lower case. */
export function languagePacks(options: {
  readonly plugin: string;
  readonly dir: string;
  readonly pack: ScriptPack | undefined;
}): Plugin {
  const id = "virtual:language-packs";
  return {
    name: "language-packs",
    resolveId: (source) => (source === id ? `\0${id}` : null),
    async load(source) {
      if (source !== `\0${id}`) return null;
      const locales = (await readdir(options.dir))
        .filter((file) => file.endsWith(".json") && file !== "en.json")
        .map((file) => file.slice(0, -".json".length))
        .toSorted();
      const packs = await Promise.all(
        locales.map(async (locale) => [
          locale,
          await packScript(
            `${options.plugin}-language-${locale.toLowerCase()}`,
            {
              text: await readFile(join(options.dir, `${locale}.json`), "utf8"),
              pack: options.pack,
            },
          ),
        ]),
      );
      return `export default ${JSON.stringify(Object.fromEntries(packs))};`;
    },
  };
}

export async function buildWorkerScript(
  options: EmbeddedWorkerOptions,
): Promise<{ readonly text: string; readonly moduleIds: readonly string[] }> {
  const { minify, sourcemap, target, ...shared } = options.config;
  const entry = entryOf(options);
  const root = typeof options.entry === "string" ? options.entry : options.id;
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
          comments: { legal: true, annotation: false },
        },
      },
    },
  });
  const outputs = Array.isArray(result) ? result : [result];
  const chunk = outputs
    .flatMap((output) => ("output" in output ? output.output : []))
    .find((item) => item.type === "chunk");
  if (!chunk) throw new Error(`The worker build of ${root} emitted no chunk`);
  const { program, comments } = parseSync("worker.js", chunk.code);
  const packages = await bundledPackages(chunk.moduleIds);
  const notice = await bundledNotice("worker.js", {
    packages,
    comments,
    manifest: options.licenceManifest,
  });
  let code = chunk.code;
  for (const comment of comments.filter(isLegalComment).toReversed())
    code = code.slice(0, comment.start) + code.slice(comment.end);
  const scoped = `${noticeComment(notice.notice)}(() => {${code}\n})();\n`;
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
    ...(notice.failures.length > 0
      ? notice.failures
      : missingNotices("worker.js", { packages, text: scoped })),
  ];
  if (failures.length > 0) {
    throw new Error(
      `The worker bundle of ${root} breaks its runtime:\n${failures.join("\n")}`,
    );
  }
  return { text: scoped, moduleIds: chunk.moduleIds };
}

export function embeddedWorker(options: EmbeddedWorkerOptions): Plugin {
  const resolvedId = `\0${options.id}`;
  return {
    name: "embedded-worker",
    resolveId(id) {
      return id === options.id ? resolvedId : null;
    },
    async load(id) {
      if (id !== resolvedId) return null;
      const { text, moduleIds } = await buildWorkerScript(options);
      for (const moduleId of moduleIds) {
        if (!moduleId.startsWith("\0") && !moduleId.endsWith(GENERATED_ENTRY))
          this.addWatchFile(moduleId);
      }
      const meta = {
        [EMBEDDED_MODULE_IDS]: options.pack ? [] : moduleIds,
      };
      if (options.form === "script")
        return { code: await scriptModule(options, text), meta };
      if (options.form !== "deflated")
        return { code: `export default ${JSON.stringify(text)};`, meta };
      const deflated = deflateRawSync(text, {
        level: constants.Z_BEST_COMPRESSION,
        memLevel: 6,
      }).toString("base64");
      return {
        code: `export default () => ${JSON.stringify(deflated)};`,
        meta,
      };
    },
  };
}
