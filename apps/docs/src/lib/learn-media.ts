import type { Plugin } from "vite";
import { normalizePath } from "vite";

import type { MediaManifest, MediaSize } from "./media-store.ts";
import { manifestFile, siteMedia } from "./media-store.ts";

export interface StepMedia extends MediaSize {
  poster?: MediaSize;
  clip?: {
    size: MediaSize;
  };
}

export type LearnMedia = Record<string, StepMedia>;

const learnDir = "public/img/learn";
const learnPrefix = "/img/learn/";
const stillPath = /^\/img\/learn\/([^/]+\/step-\d+)\.webp$/;

function sizeOf(
  entry: MediaManifest[string] | undefined,
): MediaSize | undefined {
  return entry?.width !== undefined && entry.height !== undefined
    ? { width: entry.width, height: entry.height }
    : undefined;
}

export function scanLearnMedia(manifest: MediaManifest): LearnMedia {
  const media: LearnMedia = {};
  for (const path of Object.keys(manifest).toSorted()) {
    const key = stillPath.exec(path)?.[1];
    if (!key) continue;
    const size = sizeOf(manifest[path]);
    if (!size) continue;

    const clip = manifest[`${learnPrefix}${key}.mp4`];
    const poster = sizeOf(manifest[`${learnPrefix}${key}.poster.webp`]);

    media[key] = {
      ...size,
      ...(poster && { poster }),
      ...(clip && { clip: { size: sizeOf(clip) ?? size } }),
    };
  }
  return media;
}

export function learnMediaPlugin(
  packageRoot: string,
  manifest: () => MediaManifest = () => siteMedia(packageRoot),
): Plugin {
  const inventory = (media: MediaManifest) =>
    JSON.stringify(scanLearnMedia(media));
  const manifestPath = normalizePath(`${packageRoot}/${manifestFile}`);
  const mediaRoot = `${normalizePath(`${packageRoot}/${learnDir}`)}/`;
  return {
    name: "zotlit:learn-media",
    config() {
      return { define: { __LEARN_MEDIA__: inventory(manifest()) } };
    },
    configureServer(server) {
      async function refresh(path: string) {
        const file = normalizePath(path);
        if (file !== manifestPath && !file.startsWith(mediaRoot)) return;
        const fresh = inventory(siteMedia(packageRoot));
        if (server.config.define?.__LEARN_MEDIA__ !== fresh) {
          await server.restart();
        }
      }
      server.watcher.add(manifestPath);
      server.watcher
        .on("add", (path) => void refresh(path))
        .on("change", (path) => void refresh(path))
        .on("unlink", (path) => void refresh(path));
    },
  };
}
