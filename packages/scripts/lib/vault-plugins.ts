import { execFile, spawn } from "node:child_process";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

import { FIXTURE_PLUGIN_ID } from "#fixture/layout";
import { getWatcherCommand } from "#fixture/paired-run-node";
import { parseManifest } from "#obsidian-manifest";
import { PUBLISHED_PLUGINS } from "#shell/plugins";

export interface VaultPlugin {
  readonly id: string;
  readonly app: string;
  readonly devBundleDir: string;
}

export const pluginsOption = {
  describe: "plugins to install and enable, comma-separated, in start-up order",
  type: "string",
  default: `zotlit-reader,${FIXTURE_PLUGIN_ID}`,
} as const;

export const installOption = {
  describe:
    "plugins to install without enabling, comma-separated (the Resource Pack: zotlit-resources)",
  type: "string",
  default: "",
} as const;

export const RESOURCE_PACK_PLUGIN_ID = "zotlit-resources";

export const openInstallOption = {
  ...installOption,
  describe: `${installOption.describe}; --install= leaves the Resource Pack out`,
  default: RESOURCE_PACK_PLUGIN_ID,
} as const;

export interface BuildInput {
  readonly path: string;
  readonly mtimeMs: number;
}

export function devBuildStaleReason(
  bundleMtimeMs: number | undefined,
  inputs: readonly BuildInput[],
): string | undefined {
  if (bundleMtimeMs === undefined) return "it has no development build";
  const newer = inputs.find(
    ({ path, mtimeMs }) =>
      !path.endsWith(".test.ts") && mtimeMs > bundleMtimeMs,
  );
  return newer && `${newer.path} is newer than its development build`;
}

const execFileAsync = promisify(execFile);

async function mtimeOf(path: string): Promise<number | undefined> {
  return (await stat(path).catch(() => undefined))?.mtimeMs;
}

async function resourcePackInputs(
  workspaceRoot: string,
  app: string,
): Promise<BuildInput[]> {
  const libraries = "packages/search-tokenizer/libraries";
  const { stdout } = await execFileAsync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", app],
    { cwd: workspaceRoot, maxBuffer: 64 * 1024 * 1024 },
  );
  const tracked = stdout.split("\0").filter(Boolean);
  const built = (
    await readdir(join(workspaceRoot, libraries)).catch(() => [])
  ).map((name) => `${libraries}/${name}`);
  const inputs = await Promise.all(
    [...tracked, ...built].map(async (path) => ({
      path,
      mtimeMs: await mtimeOf(join(workspaceRoot, path)),
    })),
  );
  return inputs.filter(
    (input): input is BuildInput => input.mtimeMs !== undefined,
  );
}

export async function buildResourcePackWhenStale(
  workspaceRoot: string,
  installed: readonly VaultPlugin[],
): Promise<void> {
  const pack = installed.find(({ id }) => id === RESOURCE_PACK_PLUGIN_ID);
  if (!pack) return;
  const reason = devBuildStaleReason(
    await mtimeOf(join(pack.devBundleDir, "main.js")),
    await resourcePackInputs(workspaceRoot, pack.app),
  );
  if (!reason) return;
  const { name } = JSON.parse(
    await readFile(join(workspaceRoot, pack.app, "package.json"), "utf-8"),
  ) as { name: string };
  console.error(`Building the Resource Pack: ${reason}.`);
  const { command, args } = getWatcherCommand([
    "exec",
    "turbo",
    "run",
    "build:dev",
    `--filter=${name}`,
  ]);
  const exitCode = await new Promise<number | null>((resolve, reject) => {
    spawn(command, args, {
      cwd: workspaceRoot,
      stdio: ["ignore", process.stderr, process.stderr],
    })
      .on("error", reject)
      .on("close", resolve);
  });
  if (exitCode !== 0) {
    throw new Error(
      `the Resource Pack build failed (exit ${exitCode}). Run 'pnpm exec turbo run build:dev --filter=${name}' to see why.`,
    );
  }
}

export async function resolveVaultPlugins(
  workspaceRoot: string,
  list: string,
  bundleRoot?: string,
): Promise<VaultPlugin[]> {
  const registry = await Promise.all(
    Object.values(PUBLISHED_PLUGINS).map(async ({ app }) => {
      const packageJson: unknown = JSON.parse(
        await readFile(join(workspaceRoot, app, "package.json"), "utf-8"),
      );
      const { id } = parseManifest(packageJson);
      return {
        id,
        app,
        devBundleDir: bundleRoot
          ? join(bundleRoot, id)
          : join(workspaceRoot, app, "dist-dev"),
      };
    }),
  );
  return list
    .split(",")
    .map((id) => id.trim())
    .filter((id) => id !== "")
    .map((id) => {
      const plugin = registry.find((entry) => entry.id === id);
      if (!plugin) {
        throw new Error(
          `unknown plugin "${id}"; choose from ${registry.map((entry) => entry.id).join(", ")}`,
        );
      }
      return plugin;
    });
}
