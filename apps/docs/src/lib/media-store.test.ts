import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "vite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";

import type { SignedFetch } from "./media-store.ts";
import {
  defaultMediaOrigin,
  mediaStorePlugin,
  readManifest,
  scanMedia,
  uploadMissing,
  withMedia,
  writeManifest,
} from "./media-store.ts";

const lessonBytes = Buffer.alloc(2048, "a");
const landingBytes = Buffer.alloc(3000, "b");
const stillBytes = Buffer.alloc(1100);
stillBytes.write("RIFF", 0);
stillBytes.write("WEBPVP8 ", 8);
stillBytes.writeUInt16LE(1440, 26);
stillBytes.writeUInt16LE(860, 28);
const lessonKey = "learn/demo/step-1.b2a3a502.mp4";
const landingKey = "landing/find.eb8b4d8d.mp4";
const stillKey = "learn/demo/step-1.a8139ae2.webp";
const origin = "https://media.example";
const objectUrl = (key: string) =>
  `https://acct.r2.cloudflarestorage.com/zotlit-docs-media/${key}`;

let packageRoot: string;

beforeEach(async () => {
  const workspaceRoot = await getWorkspaceRoot(import.meta.dirname);
  await mkdir(join(workspaceRoot, ".scratch"), { recursive: true });
  packageRoot = await mkdtemp(join(workspaceRoot, ".scratch/media-store-"));
  const img = join(packageRoot, "public/img");
  await mkdir(join(img, "learn/demo"), { recursive: true });
  await mkdir(join(img, "landing"), { recursive: true });
  await writeFile(join(img, "learn/demo/step-1.mp4"), lessonBytes);
  await writeFile(join(img, "learn/demo/step-1.webp"), stillBytes);
  await writeFile(
    join(img, "learn/demo/step-2.mp4"),
    "version https://git-lfs.github.com/spec/v1\noid sha256:00\nsize 1\n",
  );
  await writeFile(join(img, "landing/find.mp4"), landingBytes);
});
afterEach(() => rm(packageRoot, { recursive: true, force: true }));

describe("scanMedia", () => {
  it("keys each file by its path and content hash, reads a still's size, and leaves out a Git LFS pointer", () => {
    expect(scanMedia(packageRoot)).toEqual([
      {
        path: "/img/landing/find.mp4",
        file: join(packageRoot, "public/img/landing/find.mp4"),
        key: landingKey,
      },
      {
        path: "/img/learn/demo/step-1.mp4",
        file: join(packageRoot, "public/img/learn/demo/step-1.mp4"),
        key: lessonKey,
      },
      {
        path: "/img/learn/demo/step-1.webp",
        file: join(packageRoot, "public/img/learn/demo/step-1.webp"),
        key: stillKey,
        size: { width: 1440, height: 860 },
      },
    ]);
  });
});

describe("media.json", () => {
  it("records every media file of the checkout under its current key", () => {
    const docsRoot = join(import.meta.dirname, "../..");
    const record = readManifest(docsRoot);
    expect(withMedia(record, scanMedia(docsRoot))).toEqual(record);
  });
});

describe("the media record", () => {
  it("adds the scanned files and keeps the entries whose files are gone", () => {
    writeManifest(packageRoot, {
      "/img/blog/old.webp": {
        key: "blog/old.00000000.webp",
        width: 1,
        height: 1,
      },
    });
    writeManifest(
      packageRoot,
      withMedia(readManifest(packageRoot), scanMedia(packageRoot)),
    );
    expect(readManifest(packageRoot)).toEqual({
      "/img/blog/old.webp": {
        key: "blog/old.00000000.webp",
        width: 1,
        height: 1,
      },
      "/img/landing/find.mp4": { key: landingKey },
      "/img/learn/demo/step-1.mp4": { key: lessonKey },
      "/img/learn/demo/step-1.webp": {
        key: stillKey,
        width: 1440,
        height: 860,
      },
    });
  });
});

function fakeBucket(held: string[] = [], headStatus?: number) {
  const objects = new Map<string, { body: Buffer; headers: Headers }>(
    held.map((key) => [
      objectUrl(key),
      { body: Buffer.alloc(0), headers: new Headers() },
    ]),
  );
  const requests: string[] = [];
  const fetch: SignedFetch = async (url, init) => {
    requests.push(`${init.method} ${url}`);
    if (init.method === "HEAD") {
      const status = headStatus ?? (objects.has(url) ? 200 : 404);
      return new Response(null, { status });
    }
    objects.set(url, {
      body: Buffer.from(init.body as Uint8Array),
      headers: new Headers(init.headers),
    });
    return new Response(null, { status: 200 });
  };
  return { fetch, objects, requests };
}

describe("uploadMissing", () => {
  const send = (bucket: ReturnType<typeof fakeBucket>, dryRun = false) =>
    uploadMissing(scanMedia(packageRoot), {
      fetch: bucket.fetch,
      accountId: "acct",
      dryRun,
    });

  it("uploads the keys the bucket lacks with their type and cache header, and skips the ones it holds", async () => {
    const bucket = fakeBucket([landingKey]);
    expect(await send(bucket)).toEqual([
      { key: landingKey, state: "present" },
      { key: lessonKey, state: "uploaded" },
      { key: stillKey, state: "uploaded" },
    ]);
    expect(bucket.requests).toEqual([
      `HEAD ${objectUrl(landingKey)}`,
      `HEAD ${objectUrl(lessonKey)}`,
      `PUT ${objectUrl(lessonKey)}`,
      `HEAD ${objectUrl(stillKey)}`,
      `PUT ${objectUrl(stillKey)}`,
    ]);
    const clip = bucket.objects.get(objectUrl(lessonKey))!;
    expect(clip.body.equals(lessonBytes)).toBe(true);
    expect(clip.headers.get("content-type")).toBe("video/mp4");
    expect(clip.headers.get("cache-control")).toBe(
      "public, max-age=31536000, immutable",
    );
    const still = bucket.objects.get(objectUrl(stillKey))!;
    expect(still.body.equals(stillBytes)).toBe(true);
    expect(still.headers.get("content-type")).toBe("image/webp");
    expect(still.headers.get("cache-control")).toBe(
      "public, max-age=31536000, immutable",
    );
  });

  it("uploads nothing on a second run", async () => {
    const bucket = fakeBucket();
    await send(bucket);
    bucket.requests.length = 0;
    expect(await send(bucket)).toEqual([
      { key: landingKey, state: "present" },
      { key: lessonKey, state: "present" },
      { key: stillKey, state: "present" },
    ]);
    expect(bucket.requests).toEqual([
      `HEAD ${objectUrl(landingKey)}`,
      `HEAD ${objectUrl(lessonKey)}`,
      `HEAD ${objectUrl(stillKey)}`,
    ]);
  });

  it("sends no PUT in a dry run", async () => {
    const bucket = fakeBucket();
    expect(await send(bucket, true)).toEqual([
      { key: landingKey, state: "missing" },
      { key: lessonKey, state: "missing" },
      { key: stillKey, state: "missing" },
    ]);
    expect(bucket.objects.size).toBe(0);
  });

  it("fails on a HEAD that answers neither 200 nor 404", async () => {
    await expect(send(fakeBucket([], 403))).rejects.toThrow(
      `HEAD ${landingKey} answered 403.`,
    );
  });
});

describe("mediaStorePlugin", () => {
  async function buildSite() {
    writeManifest(packageRoot, withMedia({}, scanMedia(packageRoot)));
    await writeFile(
      join(packageRoot, "entry.js"),
      "export default __MEDIA_URLS__;\n",
    );
    const outDir = join(packageRoot, "dist");
    await build({
      root: packageRoot,
      configFile: false,
      logLevel: "silent",
      plugins: [mediaStorePlugin(packageRoot)],
      build: {
        outDir,
        minify: false,
        lib: { entry: "entry.js", formats: ["es"], fileName: "entry" },
      },
    });
    const urls = (
      (await import(pathToFileURL(join(outDir, "entry.js")).href)) as {
        default: Record<string, string>;
      }
    ).default;
    return { urls, outDir };
  }

  it("points each recorded file at its media-store key and drops it from the output", async () => {
    await writeFile(join(packageRoot, ".env"), `VITE_MEDIA_ORIGIN=${origin}\n`);
    const { urls, outDir } = await buildSite();
    expect(urls).toEqual({
      "/img/landing/find.mp4": `${origin}/${landingKey}`,
      "/img/learn/demo/step-1.mp4": `${origin}/${lessonKey}`,
      "/img/learn/demo/step-1.webp": `${origin}/${stillKey}`,
    });
    const bucket = fakeBucket();
    await uploadMissing(scanMedia(packageRoot), {
      fetch: bucket.fetch,
      accountId: "acct",
      dryRun: false,
    });
    expect(
      Object.values(urls).map((url) => objectUrl(url.slice(origin.length + 1))),
    ).toEqual([...bucket.objects.keys()]);
    expect(existsSync(join(outDir, "img/learn/demo/step-1.mp4"))).toBe(false);
    expect(existsSync(join(outDir, "img/learn/demo/step-1.webp"))).toBe(false);
    expect(existsSync(join(outDir, "img/landing/find.mp4"))).toBe(false);
    expect(
      await readFile(join(outDir, "img/learn/demo/step-2.mp4"), "utf8"),
    ).toContain("git-lfs");
  });

  it("serves the files of the checkout from /img in the dev server, and the rest from the media store", () => {
    writeManifest(packageRoot, {
      "/img/blog/old.webp": {
        key: "blog/old.00000000.webp",
        width: 1,
        height: 1,
      },
    });
    const plugin = mediaStorePlugin(packageRoot);
    const config = plugin.config as (
      config: object,
      env: { command: "serve" | "build"; mode: string },
    ) => { define: { __MEDIA_URLS__: string } };
    const urls = (command: "serve" | "build") =>
      Object.keys(
        JSON.parse(
          config({}, { command, mode: "development" }).define.__MEDIA_URLS__,
        ) as Record<string, string>,
      );
    expect(urls("serve")).toEqual(["/img/blog/old.webp"]);
    expect(urls("build")).toEqual([
      "/img/blog/old.webp",
      "/img/landing/find.mp4",
      "/img/learn/demo/step-1.mp4",
      "/img/learn/demo/step-1.webp",
    ]);
  });

  it("uses the public media store without an origin", async () => {
    const { urls } = await buildSite();
    expect(urls["/img/learn/demo/step-1.webp"]).toBe(
      `${defaultMediaOrigin}/${stillKey}`,
    );
  });
});
