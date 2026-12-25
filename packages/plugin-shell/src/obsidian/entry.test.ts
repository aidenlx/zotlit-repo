import { deflateRawSync } from "node:zlib";
import type { App, PluginManifest, Workspace } from "obsidian";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  Notice,
  resetMockPlatform,
  setMockPlatform,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { Platform } from "@zotlit/obsidian-kit/platform.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import { shellEntry } from "./entry.ts";
import type { PluginBuild } from "./plugin-version.ts";

const MINIMUM = {
  minElectronVersion: "43.0.0",
  mobileFloor: { androidWebView: "149", ios: "26.2" },
};

type System = "desktop" | "android" | "ios";

function runOn(system: System, version: string | null) {
  setMockPlatform({
    isDesktopApp: system === "desktop",
    isMobile: system !== "desktop",
    isAndroidApp: system === "android",
    isIosApp: system === "ios",
  });
  vi.spyOn(Platform, "electronVersion").mockReturnValue(version);
  vi.spyOn(Platform, "androidWebViewVersion").mockReturnValue(version);
  vi.spyOn(Platform, "iosVersion").mockResolvedValue(version);
}

beforeEach(() => {
  runOn("desktop", "43.0.0");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetMockPlatform();
});

const RELEASE: PluginBuild = { version: "2.2.6", development: false };

function entryInWindow(
  scriptFills: Record<string, unknown>,
  { build = RELEASE, manifest = RELEASE.version } = {},
) {
  const appended = Promise.withResolvers<() => void>();
  const window = {};
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", {
    createElement: () => Object.assign(new EventTarget(), { remove: () => {} }),
    head: {
      append: (script: EventTarget) =>
        appended.resolve(() => {
          Object.assign(window, scriptFills);
          script.dispatchEvent(new Event("load"));
        }),
    },
  });
  const start = () => Promise.resolve(undefined);
  const load = vi.fn(() => Promise.resolve(start));
  const belowFloor = vi.fn(() => Promise.resolve(start));
  const Entry = shellEntry(
    {
      build,
      minimum: MINIMUM,
      floor: { "temporal-polyfill/global": ["Temporal"] },
      piece: () => Promise.resolve(deflateRawSync("").toString("base64")),
      belowFloor,
      load,
    },
    "onload",
  );
  // A stub with no vault: a read or a write of data.json fails the test.
  const plugin = new Entry(
    stubService<App>("App", {
      workspace: stubService<Workspace>("Workspace", {}),
    }),
    stubService<PluginManifest>("PluginManifest", {
      id: "zotlit",
      name: "ZotLit",
      version: manifest,
    }),
  );
  return { plugin, load, belowFloor, runPiece: appended.promise };
}

it("loads the body only after the floor piece has run", async () => {
  const { plugin, load, belowFloor, runPiece } = entryInWindow({
    Temporal: {},
  });
  const loaded = plugin.onload();
  const run = await runPiece;
  expect(load).not.toHaveBeenCalled();
  run();
  await loaded;
  expect(load).toHaveBeenCalledOnce();
  expect(belowFloor).not.toHaveBeenCalled();
});

it("leaves the body unloaded where the floor piece leaves an API missing", async () => {
  const { plugin, load, belowFloor, runPiece } = entryInWindow({});
  const loaded = plugin.onload();
  (await runPiece)();
  await loaded;
  expect(load).not.toHaveBeenCalled();
  expect(belowFloor).toHaveBeenCalledOnce();
});

const FILLED = { Temporal: {} };

it.each([
  ["desktop", "43.0.0"],
  ["desktop", "45.3.4"],
  ["android", "149"],
  ["android", "158"],
  ["ios", "26.2"],
  ["ios", "26.10"],
  ["ios", "27.3.1"],
] as const)("starts on %s %s", async (system, version) => {
  runOn(system, version);
  const { plugin, load, belowFloor } = entryInWindow({});
  Object.assign(window, FILLED);
  await plugin.onload();
  expect(load).toHaveBeenCalledOnce();
  expect(belowFloor).not.toHaveBeenCalled();
});

it.each([
  ["desktop", "42.11.18"],
  ["android", "148"],
  ["ios", "26.1.1"],
  ["ios", null],
] as const)(
  "does not start on %s %s, whatever APIs the window has",
  async (system, version) => {
    runOn(system, version);
    const { plugin, load, belowFloor } = entryInWindow({});
    Object.assign(window, FILLED);
    await plugin.onload();
    expect(load).not.toHaveBeenCalled();
    expect(belowFloor).toHaveBeenCalledOnce();
  },
);

it("starts neither body where the manifest names a newer version than the build", async () => {
  const { plugin, load, belowFloor } = entryInWindow(FILLED, {
    manifest: "2.2.7",
  });
  Object.assign(window, FILLED);
  const shown = Notice.instances.length;
  await plugin.onload();
  expect(load).not.toHaveBeenCalled();
  expect(belowFloor).not.toHaveBeenCalled();
  expect(Notice.instances).toHaveLength(shown + 1);
  expect(Notice.instances[shown]!.buttons.map(({ text }) => text)).toEqual([
    "Repair",
  ]);
});

it("starts a build that is newer than its manifest", async () => {
  const { plugin, load } = entryInWindow(FILLED, {
    build: { version: "2.2.7", development: false },
    manifest: "2.2.6",
  });
  Object.assign(window, FILLED);
  await plugin.onload();
  expect(load).toHaveBeenCalledOnce();
});

it("starts a development build whatever version its manifest names", async () => {
  const { plugin, load } = entryInWindow(FILLED, {
    build: { version: "2.2.6", development: true },
    manifest: "2.2.7-dev",
  });
  Object.assign(window, FILLED);
  await plugin.onload();
  expect(load).toHaveBeenCalledOnce();
});
