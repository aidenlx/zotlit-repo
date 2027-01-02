import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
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
  readonly packageJson: { readonly version: string };
  readonly helpSourceLines: readonly string[];
  contents(pins: PackPins, mode: PackMode): Promise<PackContents>;
}

const OUT_DIR = { production: "dist", development: "dist-dev" } as const;

const gzipSmallest = promisify(gzip);

export function pinOf(pins: PackPins, name: string): PackEntryPin {
  const pin = pins[name];
  if (!pin) throw new Error(`package.json has no pin for "${name}"`);
  return pin;
}

const LICENCES = [
  "NOTICE.md",
  "COPYING.md",
  "COPYRIGHT",
  "THIRD-PARTY-LICENSES.txt",
];

const LINKED_LICENCES = "licenses";

export async function pandocLicences(packageDir: string): Promise<string> {
  const read = (file: string) => readFile(join(packageDir, file), "utf8");
  const linked = await readdir(join(packageDir, LINKED_LICENCES), {
    recursive: true,
    withFileTypes: true,
  });
  const linkedFiles = linked
    .filter((entry) => entry.isFile())
    .map((entry) => relative(packageDir, join(entry.parentPath, entry.name)))
    .sort();
  const licences = await Promise.all([
    ...LICENCES.map(read),
    ...linkedFiles.map(async (file) => `${file}:\n\n${await read(file)}`),
  ]);
  return licences
    .map((text) => text.trim().replaceAll("*/", "* /"))
    .join("\n\n");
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

export async function packContainer(
  description: PackDescription,
  mode: PackMode,
) {
  const { plugin, packageRoot, packageJson } = description;
  const pins = PUBLISHED_PLUGINS[plugin].profile.packPins(
    packageJson,
    packageRoot,
  );
  return writeContainer(await description.contents(pins, mode));
}

export async function buildPack(description: PackDescription): Promise<void> {
  const { packageRoot, packageJson } = description;
  const plugin = PUBLISHED_PLUGINS[description.plugin];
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
        ...description.helpSourceLines,
      ].join("\n"),
    )
    .strict()
    .parse();
  const isDev = options.mode === "development";
  const outDir = join(packageRoot, OUT_DIR[options.mode]);
  const workspaceRoot = await getWorkspaceRoot(packageRoot);

  const pack = await packContainer(description, options.mode);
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
