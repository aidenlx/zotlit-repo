import { stat } from "node:fs/promises";
import type { Plugin } from "vite";

import { deriveDevVersion } from "./host-build.ts";
import type { PackDescription, PackMode } from "./pack-build.ts";
import { packContainer } from "./pack-build.ts";
import type { PublishedPlugin } from "./plugins.ts";
import { PUBLISHED_PLUGINS } from "./plugins.ts";

import { releaseFileUrl, waitForFile } from "#release/public-release";

async function publishedBytes(repo: string, version: string): Promise<number> {
  const url = releaseFileUrl(repo, version, "main.js");
  const headers = await waitForFile(url, {
    attempts: 120,
    everyMs: 10_000,
    stopped: `Check the release of ${repo} ${version} before publishing the plugin.`,
  });
  const bytes = Number(headers.get("content-length"));
  if (!Number.isSafeInteger(bytes) || bytes <= 0)
    throw new Error(`Check the Content-Length of ${url} before publishing.`);
  return bytes;
}

export const packRelease = async (
  { repository: repo }: Pick<PublishedPlugin, "repository">,
  { version }: { version: string },
  { dev, localBytes }: { dev: boolean; localBytes: () => Promise<number> },
) => ({
  repo,
  version: dev ? deriveDevVersion(version) : version,
  bytes:
    !dev && process.env.ZOTLIT_PUBLISHED_PACKS === "1"
      ? await publishedBytes(repo, version)
      : await localBytes(),
});

export function packReleases(
  mode: PackMode | "inline",
  packs:
    | { core: PackDescription; pandoc: { version: string; main: URL } }
    | { reader: PackDescription },
): Plugin {
  const dev = mode === "development";
  const packMode = mode === "inline" ? "development" : mode;
  const required = (pack: PackDescription) =>
    packRelease(PUBLISHED_PLUGINS[pack.plugin], pack.packageJson, {
      dev,
      localBytes: async () => (await packContainer(pack, packMode)).byteLength,
    });
  async function releases() {
    if ("reader" in packs) return { reader: await required(packs.reader) };
    const [core, pandoc] = await Promise.all([
      required(packs.core),
      packRelease(PUBLISHED_PLUGINS.pandoc, packs.pandoc, {
        dev,
        localBytes: async () => (await stat(packs.pandoc.main)).size,
      }),
    ]);
    return { core, pandoc };
  }
  return {
    name: "pack-releases",
    async intro() {
      return `const __PACK_RELEASES__ = ${JSON.stringify(await releases())};`;
    },
  };
}
