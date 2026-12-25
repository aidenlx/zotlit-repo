import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { constants, gzip } from "node:zlib";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import type { PackEntryPin, PackPins } from "@zotlit/resource-pack/pins.ts";
import type { PackSource } from "@zotlit/resource-pack/writer.ts";
import { writePack } from "@zotlit/resource-pack/writer.ts";

import {
  buildContainerFromBundlePackage,
  deriveDevVersion,
} from "./host-build.ts";
import type { PackPluginName } from "./plugins.ts";
import { BUNDLE_PACKAGE_DIR, PUBLISHED_PLUGINS } from "./plugins.ts";

import { DEV_VAULT_CASE_ENV, getDevVaultDir } from "#dev-vault";
import { parseManifest } from "#obsidian-manifest";
import { getWorkspaceRoot } from "#package-roots";

export type PackMode = "production" | "development";

export interface PackContents {
  readonly notice: string;
  readonly entries: readonly PackSource[];
}

export interface PackDescription {
  readonly plugin: PackPluginName;
  readonly packageRoot: string;
  /** Lines of the help that say where each Pack Entry comes from. */
  readonly sources: readonly string[];
  contents(pins: PackPins, mode: PackMode): Promise<PackContents>;
}

const OUT_DIR = { production: "dist", development: "dist-dev" } as const;

const gzipSmallest = promisify(gzip);

export function pinOf(pins: PackPins, name: string): PackEntryPin {
  const pin = pins[name];
  if (!pin) throw new Error(`package.json has no pin for "${name}"`);
  return pin;
}

export function writeContainer(
  contents: PackContents,
): Promise<Uint8Array<ArrayBuffer>> {
  return writePack({
    ...contents,
    gzip: (bytes) =>
      gzipSmallest(bytes, { level: constants.Z_BEST_COMPRESSION }),
  });
}

export async function buildPack(description: PackDescription): Promise<void> {
  const { packageRoot } = description;
  const plugin = PUBLISHED_PLUGINS[description.plugin];
  const packageJson: unknown = JSON.parse(
    await readFile(join(packageRoot, "package.json"), "utf8"),
  );
  const manifest = parseManifest(packageJson);
  const options = await yargs(hideBin(process.argv))
    .usage(
      `build: the ${manifest.name} plugin, main.js (the pack container) and manifest.json`,
    )
    .option("mode", {
      describe: "the build to write",
      choices: ["production", "development"] as const,
      default: "production" as const,
    })
    .epilogue(
      [
        `production writes ${OUT_DIR.production}/, which pnpm check:bundle reads, and the bundle package`,
        `in ${BUNDLE_PACKAGE_DIR}/, which pnpm release:publish ${description.plugin} packs.`,
        `development writes ${OUT_DIR.development}/ with a dev version in the manifest, and copies it`,
        `into this worktree's Development Vault; ${DEV_VAULT_CASE_ENV}=<case> selects a Vault Case vault.`,
        ...description.sources,
      ].join("\n"),
    )
    .strict()
    .parse();
  const isDev = options.mode === "development";
  const outDir = join(packageRoot, OUT_DIR[options.mode]);
  const workspaceRoot = await getWorkspaceRoot(packageRoot);

  const pack = await writeContainer(
    await description.contents(
      plugin.profile.packPins(packageJson, packageRoot),
      options.mode,
    ),
  );
  if (isDev) {
    manifest.version = deriveDevVersion(manifest.version);
    await rm(outDir, { recursive: true, force: true });
    await mkdir(outDir, { recursive: true });
    await writeFile(join(outDir, "main.js"), pack);
  } else {
    await buildContainerFromBundlePackage(
      { packageRoot, workspaceRoot, plugin, main: pack },
      {
        version: manifest.version,
        description: manifest.description,
        author: manifest.author,
        obsidian: { name: manifest.name },
      },
    );
  }
  await writeFile(
    join(outDir, "manifest.json"),
    JSON.stringify(manifest, null, 2),
  );
  console.log(
    `${manifest.name} v${manifest.version}: main.js ${pack.length.toLocaleString("en-US")} B`,
  );

  if (isDev) {
    const vaultPluginDir = join(
      getDevVaultDir(workspaceRoot, process.env[DEV_VAULT_CASE_ENV]),
      ".obsidian",
      "plugins",
      manifest.id,
    );
    await mkdir(vaultPluginDir, { recursive: true });
    await cp(outDir, vaultPluginDir, { recursive: true });
    console.log(`Copied to dev vault: ${vaultPluginDir}`);
  }
}
