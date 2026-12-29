import { execFile } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { inspect, promisify } from "node:util";
import type { TestProject } from "vitest/node";

import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";

import type { PairedEnvironment } from "./paired-environment.ts";
import { openPairedEnvironment } from "./paired-environment.ts";
import { PACK_PLUGINS } from "./resource-pack.ts";
import { e2eResultsDir } from "./results-dir.ts";
import { isObsidianReachable } from "./vault-script.ts";

type PairedContext = Omit<PairedEnvironment, typeof Symbol.asyncDispose>;

declare module "vitest" {
  interface ProvidedContext {
    pairedEnvironment: PairedContext | null;
  }
}

const buildCompanionForCloudStandIn = (cwd: string) =>
  promisify(execFile)(
    "pnpm",
    ["exec", "turbo", "run", "@zotlit/zotero#build:dev"],
    { cwd, env: { ...process.env, ZOTLIT_CLOUD_LINE: "development" } },
  );

export default async function setup(project: TestProject) {
  const root = await getWorkspaceRoot(import.meta.dirname);
  const directory = e2eResultsDir();
  const log = join(directory, "paired-startup.log");
  await rm(log, { force: true });
  if (!(await isObsidianReachable(root))) {
    project.provide("pairedEnvironment", null);
    return;
  }
  console.log("Paired Run: checking Zotero launch and Local API readiness");
  try {
    await buildCompanionForCloudStandIn(root);
    const environment = await openPairedEnvironment(root, {
      install: PACK_PLUGINS,
    });
    const { layout, vaultPath, vaultId, baseUrl, debuggerPort } = environment;
    project.provide("pairedEnvironment", {
      layout,
      vaultPath,
      vaultId,
      baseUrl,
      debuggerPort,
    });
    console.log("Paired Run: ready");
    return async () => await environment[Symbol.asyncDispose]();
  } catch (error) {
    await mkdir(directory, { recursive: true });
    await writeFile(log, inspect(error, { depth: 8 }));
    throw new Error(
      `Paired Run setup failed before test collection. Diagnostics: ${log}`,
      { cause: error },
    );
  }
}
