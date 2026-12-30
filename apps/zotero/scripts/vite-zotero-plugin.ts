import AdmZip from "adm-zip";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { glob } from "tinyglobby";
import type { InlineConfig, LibraryFormats, Plugin, Rolldown } from "vite";
import { build, parseSync } from "vite";

import {
  bundledNotice,
  missingNotices,
  NOTICES_FILE,
} from "@zotlit/scripts/bundled-notices";
import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";
import { packagesOfBuild } from "@zotlit/scripts/shell/host-build";
import { LEGAL_FILES } from "@zotlit/scripts/shell/legal-files";

import { iconEntryPath, parseManifest } from "./manifest.ts";
import { updateUrl } from "./release-constants.ts";

type ZoteroPkg = typeof import("../package.json");

async function readPkg(pkgPath: string): Promise<ZoteroPkg> {
  return JSON.parse(await readFile(pkgPath, "utf-8")) as ZoteroPkg;
}

type BuildResult = Awaited<ReturnType<typeof build>>;
type BuildOutput = Exclude<BuildResult, { close: unknown }>;

async function addWatchTree(
  addWatchFile: (id: string) => void,
  dir: string,
): Promise<void> {
  addWatchFile(dir);
  const paths = await glob("**/*", {
    cwd: dir,
    absolute: true,
    dot: true,
    onlyFiles: false,
  });
  for (const path of paths) addWatchFile(path);
}

export interface ZoteroBuildEnv {
  mode: string;
  isProd: boolean;
  isDev: boolean;
  cloudLine: string | null;
  addonStaging: string;
  xpiOutDir: string;
}

const CLOUD_LINES = ["production", "beta", "development"];

function parseCloudLine(
  mode: string,
  value: string | undefined,
): string | null {
  if (!value) return mode === "development" ? "beta" : null;
  if (!CLOUD_LINES.includes(value)) {
    throw new Error(
      `ZOTLIT_CLOUD_LINE must be one of ${CLOUD_LINES.join(", ")}, got ${JSON.stringify(value)}`,
    );
  }
  return value;
}

export function resolveEnv(
  mode: string,
  cloudLine: string | undefined = process.env.ZOTLIT_CLOUD_LINE,
): ZoteroBuildEnv {
  const isProd = mode === "production";
  const isDev = mode === "development";
  return {
    mode,
    isProd,
    isDev,
    cloudLine: parseCloudLine(mode, cloudLine),
    addonStaging: isProd ? "dist/addon" : "dist-dev/addon",
    xpiOutDir: isProd ? "dist" : "dist-dev",
  };
}

export interface ZoteroIifeBundleOpts {
  entry: string;
  iifeName: string;
  fileName: string;
  exports: readonly string[];
  emptyOutDir?: boolean;
  target?: string;
}

export function zoteroSandboxConfig(
  root: string,
  env: ZoteroBuildEnv,
  bundle: ZoteroIifeBundleOpts,
): InlineConfig {
  return {
    configFile: false,
    mode: env.mode,
    oxc: { jsx: { runtime: "automatic", importSource: "preact" } },
    define: {
      __DEV__: JSON.stringify(env.isDev),
      __CLOUD_LINE__: JSON.stringify(env.cloudLine),
      "process.env.NODE_ENV": JSON.stringify(env.mode),
    },
    build: {
      lib: {
        entry: resolve(root, bundle.entry),
        formats: ["iife"] satisfies LibraryFormats[],
        name: bundle.iifeName,
        fileName: () => bundle.fileName,
        cssFileName: "prefs",
      },
      outDir: env.addonStaging,
      emptyOutDir: bundle.emptyOutDir ?? false,
      sourcemap: false,
      minify: env.isProd,
      target: bundle.target ?? "es2022",
      copyPublicDir: false,
      rolldownOptions: {
        treeshake: {
          moduleSideEffects: [
            { test: /[\\/]src[\\/]cloud[\\/]/u, sideEffects: false },
          ],
        },
        output: {
          banner: `/* GENERATED ${bundle.fileName} — DO NOT EDIT */`,
          footer: bundle.exports
            .map((name) => `var ${name} = ${bundle.iifeName}.${name};`)
            .join("\n"),
          codeSplitting: false,
        },
      },
    },
  };
}

export interface ZoteroBuildPluginOpts {
  root: string;
  env: ZoteroBuildEnv;
  bootstrapBundle: ZoteroIifeBundleOpts;
  /** The Tailwind entry that the stylesheet comes from. */
  stylesheet: string;
}

export function zoteroBuildPlugin({
  root,
  env,
  bootstrapBundle,
  stylesheet,
}: ZoteroBuildPluginOpts): Plugin {
  const { addonStaging, xpiOutDir, isProd } = env;
  const pkgPath = join(root, "package.json");
  const require = createRequire(pkgPath);
  const addonSrcDir = join(root, "addon");
  const addonDistDir = join(root, addonStaging);
  const bootstrapEntryPath = resolve(root, bootstrapBundle.entry);
  const xpiAbsoluteOutDir = join(root, xpiOutDir);
  let bootstrapOutput: Rolldown.RolldownOutput["output"][number][] = [];

  return {
    name: "zotero-build",
    async buildStart() {
      await rm(addonDistDir, { recursive: true, force: true });

      this.addWatchFile(pkgPath);
      this.addWatchFile(bootstrapEntryPath);
      await addWatchTree(this.addWatchFile.bind(this), addonSrcDir);

      const { zotero } = await readPkg(pkgPath);
      this.addWatchFile(require.resolve(zotero.icon));

      const result = (await build(
        zoteroSandboxConfig(root, env, bootstrapBundle),
      )) as BuildOutput;
      const outputs = Array.isArray(result) ? result : [result];
      bootstrapOutput = outputs.flatMap(({ output }) => output);
      for (const chunk of bootstrapOutput) {
        if (chunk.type !== "chunk") continue;
        for (const id of chunk.moduleIds) this.addWatchFile(id);
      }
    },
    async writeBundle(_options, bundle) {
      const pkg = await readPkg(pkgPath);

      const manifest = parseManifest(pkg, updateUrl(pkg.version));

      await cp(addonSrcDir, addonDistDir, { recursive: true });

      const iconDest = join(addonDistDir, iconEntryPath(pkg.zotero.icon));
      await mkdir(dirname(iconDest), { recursive: true });
      await cp(require.resolve(pkg.zotero.icon), iconDest);

      await writeFile(
        join(addonDistDir, "manifest.json"),
        `${JSON.stringify(manifest, null, 2)}\n`,
      );

      const packages = await packagesOfBuild(
        [...bootstrapOutput, ...Object.values(bundle)],
        join(root, stylesheet),
      );
      const comments = await Promise.all(
        [bootstrapBundle.fileName, ...Object.keys(bundle)]
          .filter((file) => file.endsWith(".js"))
          .map(async (file) => {
            const code = await readFile(join(addonDistDir, file), "utf8");
            return parseSync(file, code).comments;
          }),
      );
      const { notice, failures } = await bundledNotice("The add-on", {
        packages,
        comments: comments.flat(),
      });
      if (failures.length > 0) throw new Error(failures.join("\n"));
      await writeFile(join(addonDistDir, NOTICES_FILE), notice);
      const workspaceRoot = await getWorkspaceRoot(root);
      for (const file of LEGAL_FILES)
        await cp(join(workspaceRoot, file), join(addonDistDir, file));

      if (isProd || !this.meta.watchMode) {
        const xpiName = isProd
          ? `zotlit-zotero-${pkg.version}.xpi`
          : `zotlit-zotero-${pkg.version}-dev.xpi`;
        await mkdir(xpiAbsoluteOutDir, { recursive: true });
        const xpiPath = join(xpiAbsoluteOutDir, xpiName);
        const zip = new AdmZip();
        zip.addLocalFolder(addonDistDir);
        zip.writeZip(xpiPath);
        const xpi = new AdmZip(xpiPath);
        const missing = [
          ...LEGAL_FILES.filter((file) => !xpi.getEntry(file)).map(
            (file) => `${xpiName} does not hold ${file}`,
          ),
          ...missingNotices(xpiName, {
            packages,
            text: xpi.getEntry(NOTICES_FILE)?.getData().toString("utf8") ?? "",
          }),
        ];
        if (missing.length > 0) throw new Error(missing.join("\n"));
        console.log(`Wrote ${xpiName}`);
      }
    },
  };
}
