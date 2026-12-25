#!/usr/bin/env node
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import { DEV_VAULT_CASE_ENV, getDevVaultDir } from "@zotlit/scripts/dev-vault";
import { parseManifest } from "@zotlit/scripts/obsidian-manifest";
import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";
import {
  buildContainerFromBundlePackage,
  deriveDevVersion,
} from "@zotlit/scripts/shell/host-build";
import {
  BUNDLE_PACKAGE_DIR,
  PUBLISHED_PLUGINS,
} from "@zotlit/scripts/shell/plugins";
import {
  readZotLitPackEntries,
  ZOTLIT_PACK_SCRIPTS_ENV,
} from "@zotlit/scripts/shell/zotlit-pack-entries";
import { treeBuild } from "@zotlit/search-tokenizer/libraries.ts";
import { packPins } from "@zotlit/search-tokenizer/pack-pins.ts";

import { buildResourcePack } from "./pack.ts";

const OUT_DIR = { production: "dist", development: "dist-dev" } as const;

const options = await yargs(hideBin(process.argv))
  .usage(
    "build: the Resource Pack plugin, main.js (the pack container) and manifest.json",
  )
  .option("mode", {
    describe: "the build to write",
    choices: ["production", "development"] as const,
    default: "production" as const,
  })
  .epilogue(
    [
      `production writes ${OUT_DIR.production}/, which pnpm check:bundle reads, and the bundle package`,
      `in ${BUNDLE_PACKAGE_DIR}/, which pnpm release:publish resources packs.`,
      `development writes ${OUT_DIR.development}/ with a dev version in the manifest, and copies it`,
      `into this worktree's Development Vault; ${DEV_VAULT_CASE_ENV}=<case> selects a Vault Case vault.`,
      "Each Pack Entry comes from its installed upstream package and must equal its pin: the Pandoc",
      "Engine and the outline model from package.json (packEntries), the Search Tokenizer entries",
      "from the Tokenizer Build in packages/search-tokenizer/libraries/, at the version of this pack.",
      "production also packs the worker scripts that the production build of ZotLit writes to",
      `apps/obsidian/dist/pack-entries/, at the version of ZotLit; development leaves them in ZotLit's main.js, or with ${ZOTLIT_PACK_SCRIPTS_ENV}=1 packs those of apps/obsidian/dist/pack-entries-dev/.`,
    ].join("\n"),
  )
  .strict()
  .parse();
const isDev = options.mode === "development";

const packageRoot = resolve(import.meta.dirname, "..");
const outDir = join(packageRoot, OUT_DIR[options.mode]);
const packageJson: unknown = JSON.parse(
  await readFile(join(packageRoot, "package.json"), "utf8"),
);

const searchTokenizer = join(
  packageRoot,
  "node_modules",
  "@zotlit",
  "search-tokenizer",
);
const tree = treeBuild({ directory: join(searchTokenizer, "libraries") });
const zotlit =
  isDev && process.env[ZOTLIT_PACK_SCRIPTS_ENV] !== "1"
    ? []
    : await readZotLitPackEntries(
        join(
          await getWorkspaceRoot(packageRoot),
          PUBLISHED_PLUGINS.desktop.app,
        ),
        options.mode,
      );
const pack = await buildResourcePack({
  zotlit: zotlit.map(({ name, bytes, sha256, version }) => ({
    name,
    bytes,
    sha256,
    upstreamVersion: version,
  })),
  pins: packPins(packageJson, { tree }),
  pandocWasm: join(packageRoot, "node_modules", "pandoc-wasm"),
  pdfOutline: join(packageRoot, "node_modules", "@zotlit", "pdf-outline"),
  pdfReader: join(packageRoot, "node_modules", "@zotlit", "pdf-reader"),
  pdfjs: join(packageRoot, "node_modules", "@zotlit", "pdfjs"),
  searchTokenizer,
  tree,
});
const manifest = parseManifest(packageJson);
if (isDev) manifest.version = deriveDevVersion(manifest.version);

if (isDev) {
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  await writeFile(join(outDir, "main.js"), pack);
} else {
  await buildContainerFromBundlePackage(
    {
      packageRoot,
      workspaceRoot: await getWorkspaceRoot(packageRoot),
      plugin: PUBLISHED_PLUGINS.resources,
      main: pack,
    },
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
  `Resource Pack v${manifest.version}: main.js ${pack.length.toLocaleString("en-US")} B`,
);
if (tree.build?.local)
  console.log(
    `Search Tokenizer: a local build for the source digest ${tree.build.digest}, not for a release`,
  );

if (isDev) {
  const vaultPluginDir = join(
    getDevVaultDir(
      await getWorkspaceRoot(packageRoot),
      process.env[DEV_VAULT_CASE_ENV],
    ),
    ".obsidian",
    "plugins",
    manifest.id,
  );
  await mkdir(vaultPluginDir, { recursive: true });
  await cp(outDir, vaultPluginDir, { recursive: true });
  console.log(`Copied to dev vault: ${vaultPluginDir}`);
}
