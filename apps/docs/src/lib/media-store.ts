import { createHash } from "node:crypto";
import {
  existsSync,
  globSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { extname, join, resolve } from "node:path";
import type { Plugin } from "vite";
import { loadEnv, normalizePath } from "vite";

export const mediaBucket = "zotlit-docs-media";

export const mediaCacheControl = "public, max-age=31536000, immutable";

export const defaultMediaOrigin = "https://media.zotlit.com";

export const manifestFile = "media.json";

const contentTypes: Record<string, string> = {
  ".mp4": "video/mp4",
  ".webp": "image/webp",
};

export function mediaContentType(key: string): string {
  const type = contentTypes[extname(key)];
  if (!type)
    throw new Error(
      `${key}: the media store takes only ${Object.keys(contentTypes).join(", ")} files.`,
    );
  return type;
}

export interface MediaSize {
  width: number;
  height: number;
}

export interface MediaEntry {
  key: string;
  width?: number;
  height?: number;
}

export type MediaManifest = Record<string, MediaEntry>;

export interface StoredMedia {
  path: string;
  file: string;
  key: string;
  size?: MediaSize;
}

const imgDir = "public/img";
const mediaPatterns = ["**/*.webp", "learn/*/step-*.mp4", "landing/*.mp4"];

export function isMediaBytes(bytes: Uint8Array): boolean {
  return (
    bytes.length > 1024 &&
    !String.fromCharCode(...bytes.subarray(0, 7)).startsWith("version")
  );
}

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

export function scanMedia(packageRoot: string): StoredMedia[] {
  const root = resolve(packageRoot, imgDir);
  return globSync(mediaPatterns, { cwd: root })
    .map(normalizePath)
    .toSorted()
    .flatMap((rel): StoredMedia[] => {
      const file = join(root, rel);
      const bytes = readFileSync(file);
      if (!isMediaBytes(bytes)) return [];
      const ext = extname(rel);
      const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 8);
      const size = ext === ".mp4" ? mp4Size(bytes) : webpSize(bytes);
      return [
        {
          path: `/img/${rel}`,
          file,
          key: `${rel.slice(0, -ext.length)}.${hash}${ext}`,
          ...(size && { size }),
        },
      ];
    });
}

export function readManifest(packageRoot: string): MediaManifest {
  const file = join(packageRoot, manifestFile);
  return existsSync(file)
    ? (JSON.parse(readFileSync(file, "utf8")) as MediaManifest)
    : {};
}

export function withMedia(
  manifest: MediaManifest,
  media: readonly StoredMedia[],
): MediaManifest {
  const entries: MediaManifest = { ...manifest };
  for (const { path, key, size } of media) entries[path] = { key, ...size };
  return Object.fromEntries(
    Object.entries(entries).toSorted(([a], [b]) => (a < b ? -1 : 1)),
  );
}

export function siteMedia(packageRoot: string): MediaManifest {
  return withMedia(readManifest(packageRoot), scanMedia(packageRoot));
}

export function writeManifest(packageRoot: string, manifest: MediaManifest) {
  writeFileSync(
    join(packageRoot, manifestFile),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
}

export function mediaUrls(
  manifest: MediaManifest,
  origin: string,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(manifest).map(([path, { key }]) => [
      path,
      `${origin}/${key}`,
    ]),
  );
}

export function mediaOrigin(packageRoot: string, mode: string): string {
  return (
    loadEnv(mode, packageRoot, "VITE_MEDIA_ORIGIN").VITE_MEDIA_ORIGIN ||
    defaultMediaOrigin
  );
}

export type SignedFetch = (url: string, init: RequestInit) => Promise<Response>;

export interface UploadResult {
  key: string;
  state: "present" | "uploaded" | "missing";
}

export async function uploadMissing(
  media: readonly StoredMedia[],
  {
    fetch,
    accountId,
    dryRun,
  }: { fetch: SignedFetch; accountId: string; dryRun: boolean },
): Promise<UploadResult[]> {
  const results: UploadResult[] = [];
  for (const { key, file } of media) {
    const url = `https://${accountId}.r2.cloudflarestorage.com/${mediaBucket}/${key}`;
    const head = await fetch(url, { method: "HEAD" });
    if (head.ok) {
      results.push({ key, state: "present" });
      continue;
    }
    if (head.status !== 404) {
      throw new Error(`HEAD ${key} answered ${head.status}.`);
    }
    if (dryRun) {
      results.push({ key, state: "missing" });
      continue;
    }
    const put = await fetch(url, {
      method: "PUT",
      body: readFileSync(file),
      headers: {
        "Content-Type": mediaContentType(key),
        "Cache-Control": mediaCacheControl,
      },
    });
    if (!put.ok) {
      throw new Error(`PUT ${key} answered ${put.status}: ${await put.text()}`);
    }
    results.push({ key, state: "uploaded" });
  }
  return results;
}

export function mediaStorePlugin(
  packageRoot: string,
  manifest: () => MediaManifest = () => siteMedia(packageRoot),
): Plugin {
  let stored: MediaManifest = {};
  return {
    name: "zotlit:media-store",
    config(_config, { command, mode }) {
      stored = manifest();
      const local = new Set(
        command === "serve"
          ? scanMedia(packageRoot).map(({ path }) => path)
          : [],
      );
      const remote = Object.fromEntries(
        Object.entries(stored).filter(([path]) => !local.has(path)),
      );
      const urls = mediaUrls(remote, mediaOrigin(packageRoot, mode));
      return { define: { __MEDIA_URLS__: JSON.stringify(urls) } };
    },
    writeBundle(options) {
      if (this.environment.name !== "client") return;
      for (const path of Object.keys(stored)) {
        rmSync(join(options.dir!, path), { force: true });
      }
    },
  };
}
