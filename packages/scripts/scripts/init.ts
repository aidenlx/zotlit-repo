#!/usr/bin/env zx

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type {} from "zx/globals";

import { OBSIDIAN_RUNTIME_VERSION } from "#obsidian-runtime";

$.verbose = true;

const primary = argv._[0];

if (primary) {
  await $`pnpm install --frozen-lockfile --prefer-offline`;
} else {
  await $`pnpm install --frozen-lockfile`;
}

await $`turbo run generate:language-packs generate`;

const tokenizerBuild =
  await $`node packages/search-tokenizer/scripts/tokenizer-build.ts`.nothrow();
if (tokenizerBuild.exitCode !== 0)
  console.warn(
    "warning: this worktree has no Tokenizer Build, so the tests that read the Search Tokenizer libraries fail until it does. Each task that reads them asks for it again.",
  );

const pandocRelease =
  await $`node apps/pandoc-pack/scripts/pandoc-release.ts`.nothrow();
if (pandocRelease.exitCode !== 0)
  console.warn(
    "warning: this worktree has no Pandoc release, so the Pandoc Pack build and the tests of the Pandoc Engine download it when they run.",
  );

const citationGold =
  await $`node packages/citations/scripts/citation-gold.ts prefetch`.nothrow();
if (citationGold.exitCode !== 0)
  console.warn(
    "warning: the citation gold set will download its styles, locales and citeproc-js when it runs.",
  );

const fixtureDownloads =
  await $`node packages/scripts/scripts/fixture-downloads.ts`.nothrow();
if (fixtureDownloads.exitCode !== 0)
  console.warn(
    "warning: the Fixture will download its style and Hot Reload when it is built.",
  );

if (process.env.GITHUB_ACTIONS !== "true") {
  const electron =
    await $`node packages/electron-renderer/node_modules/electron/install.js`.nothrow();
  if (electron.exitCode !== 0)
    console.warn(
      "warning: this worktree has no Electron binary, so the browser tests of packages/pdf-reader, packages/annotations, apps/obsidian and apps/resources fail until it does. Run: mise run init",
    );
}

const obsidianRuntime = OBSIDIAN_RUNTIME_VERSION;
const asarDirs: Record<string, string[]> = {
  darwin: [
    join(homedir(), "Library/Application Support/obsidian"),
    "/Applications/Obsidian.app/Contents/Resources",
  ],
  linux: [join(homedir(), ".config/obsidian")],
  win32: [join(process.env.APPDATA ?? "", "obsidian")],
};
const { runAsarExtractScript } = await import("#obsidian-runtime-extract");
let runtimeAsar: string | undefined;
for (const dir of asarDirs[process.platform] ?? []) {
  for (const name of [`obsidian-${obsidianRuntime}.asar`, "obsidian.asar"]) {
    const file = join(dir, name);
    if (runtimeAsar || !existsSync(file)) continue;
    const probe = await runAsarExtractScript("probe-version.mjs", file).catch(
      () => undefined,
    );
    if (probe?.stdout.trim() === obsidianRuntime) runtimeAsar = file;
  }
}
if (runtimeAsar) {
  const { stderr } = await runAsarExtractScript("extract.mjs", runtimeAsar);
  process.stderr.write(stderr);
} else {
  console.warn(
    `warning: no installed Obsidian ${obsidianRuntime} archive found; the Electron tests of packages/pdf-reader and packages/annotations need node_modules/.ob-rev-${obsidianRuntime}/. Install Obsidian ${obsidianRuntime}, then run: mise run init`,
  );
}
