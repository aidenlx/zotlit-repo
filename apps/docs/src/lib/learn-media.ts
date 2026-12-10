import { existsSync, globSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Plugin } from "vite";
import { normalizePath } from "vite";

export interface MediaSize {
  width: number;
  height: number;
}

export interface StepMedia extends MediaSize {
  poster?: MediaSize;
  clip?: {
    size: MediaSize;
  };
}

export type LearnMedia = Record<string, StepMedia>;

const learnDir = "public/img/learn";

export function webpSize(bytes: Uint8Array): MediaSize | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const text = (at: number, length: number) =>
    String.fromCharCode(...bytes.subarray(at, at + length));
  if (bytes.length < 30 || text(0, 4) !== "RIFF" || text(8, 4) !== "WEBP") {
    return undefined;
  }
  switch (text(12, 4)) {
    case "VP8 ":
      return {
        width: view.getUint16(26, true) & 0x3fff,
        height: view.getUint16(28, true) & 0x3fff,
      };
    case "VP8L": {
      const bits = view.getUint32(21, true);
      return {
        width: (bits & 0x3fff) + 1,
        height: ((bits >> 14) & 0x3fff) + 1,
      };
    }
    case "VP8X": {
      const read24 = (at: number) =>
        bytes[at]! | (bytes[at + 1]! << 8) | (bytes[at + 2]! << 16);
      return { width: read24(24) + 1, height: read24(27) + 1 };
    }
    default:
      return undefined;
  }
}

export function mp4Size(bytes: Uint8Array): MediaSize | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tkhd = [0x74, 0x6b, 0x68, 0x64];
  for (let at = 4; at + 4 <= bytes.length; at++) {
    if (tkhd.some((byte, i) => bytes[at + i] !== byte)) continue;
    const body = at + 4;
    const sizeAt = body + (bytes[body] === 1 ? 88 : 76);
    if (sizeAt + 8 > bytes.length) return undefined;
    const width = view.getUint32(sizeAt) >>> 16;
    const height = view.getUint32(sizeAt + 4) >>> 16;
    if (width > 0 && height > 0) return { width, height };
  }
  return undefined;
}

export function scanLearnMedia(packageRoot: string): LearnMedia {
  const root = resolve(packageRoot, learnDir);
  if (!existsSync(root)) return {};

  const media: LearnMedia = {};
  const stills = globSync("*/step-*.webp", { cwd: root })
    .map(normalizePath)
    .filter((file) => /\/step-\d+\.webp$/.test(file))
    .toSorted();
  for (const file of stills) {
    const key = file.replace(/\.webp$/, "");
    const size = webpSize(readFileSync(join(root, file)));
    if (!size) continue;

    const clipPath = join(root, `${key}.mp4`);
    const clip = existsSync(clipPath)
      ? { size: mp4Size(readFileSync(clipPath)) ?? size }
      : undefined;
    const posterPath = join(root, `${key}.poster.webp`);
    const poster = existsSync(posterPath)
      ? webpSize(readFileSync(posterPath))
      : undefined;

    media[key] = {
      ...size,
      ...(poster && { poster }),
      ...(clip && { clip }),
    };
  }
  return media;
}

export function learnMediaPlugin(packageRoot: string): Plugin {
  const inventory = () => JSON.stringify(scanLearnMedia(packageRoot));
  const mediaRoot = `${normalizePath(resolve(packageRoot, learnDir))}/`;
  return {
    name: "zotlit:learn-media",
    config() {
      return { define: { __LEARN_MEDIA__: inventory() } };
    },
    configureServer(server) {
      async function refresh(path: string) {
        if (!normalizePath(path).startsWith(mediaRoot)) return;
        const fresh = inventory();
        if (server.config.define?.__LEARN_MEDIA__ !== fresh) {
          await server.restart();
        }
      }
      server.watcher
        .on("add", (path) => void refresh(path))
        .on("change", (path) => void refresh(path))
        .on("unlink", (path) => void refresh(path));
    },
  };
}
