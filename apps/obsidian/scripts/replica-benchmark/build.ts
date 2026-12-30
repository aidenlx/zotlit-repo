import { execFileSync } from "node:child_process";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { build } from "vite";

import {
  getPackageRoot,
  getWorkspaceRoot,
} from "@zotlit/scripts/package-roots";
import { embeddedWorker } from "@zotlit/scripts/shell/embedded-worker";
import { sqliteEngine } from "@zotlit/search-tokenizer/libraries.ts";

import { acceptedBinaries } from "../accepted-binaries.ts";
import { floorPieceRoot, webWorkerRoot } from "../web-worker.ts";

export const packageRoot = getPackageRoot(import.meta.filename);
export const workspaceRoot = await getWorkspaceRoot(packageRoot);
export const PLUGIN_ID = "zotlit";

const git = (...args: string[]) =>
  execFileSync("git", ["-C", workspaceRoot, ...args], {
    encoding: "utf8",
  }).trim();

export async function buildWorker(outDir: string, label: string) {
  const texts: string[] = [];
  for (const root of [
    webWorkerRoot("production", undefined),
    floorPieceRoot("production"),
  ]) {
    const options = { ...root, form: "string" as const };
    const load = embeddedWorker(options).load as (
      this: unknown,
      id: string,
    ) => Promise<{ code: string }>;
    const { code: module } = await load.call(
      {
        addWatchFile: () => undefined,
        error: (message: string) => {
          throw new Error(message);
        },
      },
      `\0${options.id}`,
    );
    texts.push(
      JSON.parse(
        module.replace(/^export default /, "").replace(/;$/, ""),
      ) as string,
    );
  }
  await mkdir(outDir, { recursive: true });
  const [source = "", floor = ""] = texts;
  await writeFile(join(outDir, "worker-source.js"), source);
  await writeFile(join(outDir, "worker-floor.js"), floor);
  await copyFile(sqliteEngine(), join(outDir, "sqlite3.wasm"));
  const engine = acceptedBinaries()["sqlite-engine"]!;
  const info = {
    label,
    branch: git("rev-parse", "--abbrev-ref", "HEAD"),
    commit: git("rev-parse", "HEAD"),
    dirty: git("status", "--porcelain", "--untracked-files=no") !== "",
    sqliteEngine: engine.version,
    tokenizerVersion: engine.tokenizerVersion,
    workerBytes: Buffer.byteLength(source),
    builtAt: Temporal.Now.instant().toString(),
  };
  await writeFile(
    join(outDir, "worker-build.json"),
    JSON.stringify(info, null, 2),
  );
  return info;
}

export async function buildPlugin(outDir: string, serverUrl: string) {
  await build({
    root: packageRoot,
    configFile: join(packageRoot, "vite.config.ts"),
    mode: "development",
    define: { __REPLICA_BENCH_SERVER__: JSON.stringify(serverUrl) },
  });
  await mkdir(outDir, { recursive: true });
  for (const name of [...PLUGIN_FILES, "benchmark.mjs"])
    await copyFile(join(packageRoot, "dist-dev", name), join(outDir, name));
}

export const PLUGIN_FILES = ["manifest.json", "main.js", "styles.css"];
