import { afterEach, expect, it, vi } from "vitest";

import { packRelease } from "./pack-releases.ts";

const plugin = { repository: "zotlit/pack" };
const manifest = { version: "2.3.0-beta.1" };

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("uses the local container size and development version without a download", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const release = await packRelease(plugin, manifest, {
    dev: true,
    localBytes: async () => 101,
  });
  expect(release).toEqual({
    repo: "zotlit/pack",
    version: "2.3.0-beta.1.dev",
    bytes: 101,
  });
  expect(fetch).not.toHaveBeenCalled();
});

it("publishes the size of the pinned main.js even when the local pack differs", async () => {
  vi.stubEnv("ZOTLIT_PUBLISHED_PACKS", "1");
  const fetch = vi.fn(
    async () =>
      new Response(null, {
        headers: { "Content-Length": "12345" },
      }),
  );
  vi.stubGlobal("fetch", fetch);
  const release = await packRelease(plugin, manifest, {
    dev: false,
    localBytes: async () => 101,
  });
  expect(fetch).toHaveBeenCalledWith(
    "https://github.com/zotlit/pack/releases/download/2.3.0-beta.1/main.js",
    { method: "HEAD" },
  );
  expect(release).toEqual({
    repo: "zotlit/pack",
    version: "2.3.0-beta.1",
    bytes: 12345,
  });
});

it("stops a publish when the asset has no size", async () => {
  vi.stubEnv("ZOTLIT_PUBLISHED_PACKS", "1");
  vi.stubGlobal("fetch", async () => new Response(null));
  await expect(
    packRelease(plugin, manifest, {
      dev: false,
      localBytes: async () => 101,
    }),
  ).rejects.toThrow(/Content-Length/);
});
