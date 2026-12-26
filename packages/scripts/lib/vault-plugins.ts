import { execFile, spawn } from "node:child_process";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

import { FIXTURE_PLUGIN_ID, holdsZotLit } from "#fixture/layout";
import { getWatcherCommand } from "#fixture/paired-run-node";
import { parseManifest } from "#obsidian-manifest";
import { PUBLISHED_PLUGINS } from "#shell/plugins";

const RESOURCE_PACK_ID = "zotlit-resources";
const READER_PACK_ID = "zotlit-reader-pack";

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
    "plugins to install without enabling, comma-separated (the Resource Pack: zotlit-resources, the Reader Pack: zotlit-reader-pack, the Pandoc Pack: zotlit-pandoc)",
  type: "string",
  default: `${RESOURCE_PACK_ID},${READER_PACK_ID}`,
} as const;

const PACKS = {
  [RESOURCE_PACK_ID]: {
    title: "the Resource Pack",
    externalBuildInputs: ["packages/search-tokenizer/libraries"],
  },
  [READER_PACK_ID]: { title: "the Reader Pack", externalBuildInputs: [] },
  "zotlit-pandoc": { title: "the Pandoc Pack", externalBuildInputs: [] },
} as const satisfies Record<
  string,
  { readonly title: string; readonly externalBuildInputs: readonly string[] }
>;

type PackId = keyof typeof PACKS;

const isPackId = (id: string): id is PackId => Object.hasOwn(PACKS, id);

export const openInstallOption = {
  ...installOption,
  describe: `${installOption.describe}; --install= leaves every pack out, and ZotLit and ZotLit Reader then start no feature`,
  default: Object.keys(PACKS).join(","),
} as const;

export function startsZotLit(
  plugins: readonly { readonly id: string }[],
  installed: readonly { readonly id: string }[],
): boolean {
  return (
    holdsZotLit(plugins) && installed.some(({ id }) => id === RESOURCE_PACK_ID)
  );
}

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

async function packInputs(
  workspaceRoot: string,
  app: string,
  externalBuildInputs: readonly string[],
): Promise<BuildInput[]> {
  const { stdout } = await execFileAsync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", app],
    { cwd: workspaceRoot, maxBuffer: 64 * 1024 * 1024 },
  );
  const tracked = stdout.split("\0").filter(Boolean);
  const built = (
    await Promise.all(
      externalBuildInputs.map(async (dir) =>
        (await readdir(join(workspaceRoot, dir)).catch(() => [])).map(
          (name) => `${dir}/${name}`,
        ),
      ),
    )
  ).flat();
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

export async function buildPacksWhenStale(
  workspaceRoot: string,
  installed: readonly VaultPlugin[],
): Promise<void> {
  for (const pack of installed) {
    if (!isPackId(pack.id)) continue;
    const { title, externalBuildInputs } = PACKS[pack.id];
    const reason = devBuildStaleReason(
      await mtimeOf(join(pack.devBundleDir, "main.js")),
      await packInputs(workspaceRoot, pack.app, externalBuildInputs),
    );
    if (!reason) continue;
    const { name } = JSON.parse(
      await readFile(join(workspaceRoot, pack.app, "package.json"), "utf-8"),
    ) as { name: string };
    console.error(`Building ${title}: ${reason}.`);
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
        `the build of ${title} failed (exit ${exitCode}). Run 'pnpm exec turbo run build:dev --filter=${name}' to see why.`,
      );
    }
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
