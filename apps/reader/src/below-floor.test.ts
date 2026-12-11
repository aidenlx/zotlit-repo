import type { App, PluginManifest } from "obsidian";
import { afterEach, expect, it, vi } from "vitest";

import {
  Notice,
  resetMockPlatform,
  setMockPlatform,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import type { ShellEntryPlugin } from "@zotlit/plugin-shell/obsidian/entry.ts";

import { start } from "./below-floor.ts";

import { obsidian } from "#package-manifest";

const piece = vi.hoisted(() => vi.fn(() => ""));
vi.mock("virtual:floor-piece", () => ({ default: piece }));

const { androidWebView, ios } = obsidian.mobileFloor;

const ANDROID_120 =
  "Mozilla/5.0 (Linux; Android 10; K; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.6099.230 Mobile Safari/537.36";

afterEach(() => {
  vi.unstubAllGlobals();
  resetMockPlatform();
});

const plugin = stubService<ShellEntryPlugin>("Plugin", {
  manifest: stubService<PluginManifest>("PluginManifest", {
    name: "ZotLit Reader",
    version: "1.0.0",
  }),
});

it.each([
  [
    "isAndroidApp",
    ANDROID_120,
    `ZotLit Reader needs version ${androidWebView} or later.`,
  ],
  [
    "isIosApp",
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
    `ZotLit Reader needs iOS ${ios} or later.`,
  ],
] as const)(
  "names the Mobile floor of the package in the below-floor notice (%s)",
  async (platform, userAgent, floor) => {
    setMockPlatform({ isDesktopApp: false, isMobile: true, [platform]: true });
    vi.stubGlobal("navigator", { userAgent });
    const shown = Notice.instances.length;

    await start(plugin);

    expect(Notice.instances.slice(shown)[0]?.message).toContain(floor);
  },
);

const manifest: PluginManifest = {
  id: "zotlit-reader",
  name: "ZotLit Reader",
  version: "0.1.0",
  minAppVersion: "1.15.1",
  author: "AidenLx",
  description: "",
};

it("shows the below-floor notice and starts no reader on a WebView that cannot inflate raw deflate", async () => {
  setMockPlatform({ isDesktopApp: false, isMobile: true, isAndroidApp: true });
  vi.stubGlobal("navigator", { userAgent: ANDROID_120 });
  vi.stubGlobal(
    "DecompressionStream",
    class {
      constructor(format: string) {
        throw new TypeError(`Unsupported compression format: '${format}'`);
      }
    },
  );
  const { default: ZotLitReaderPlugin } = await import("./main.ts");
  const app = stubService<App>("App", {
    workspace: stubService<App["workspace"]>("Workspace", {}),
  });
  const reader = new ZotLitReaderPlugin(app, manifest);
  const registerView = vi.fn();
  Object.assign(reader, { registerView });
  const shown = Notice.instances.length;

  await expect(reader.onload()).resolves.toBeUndefined();

  const notices = Notice.instances.slice(shown);
  expect(notices).toHaveLength(1);
  expect(notices[0]?.message).toContain(
    "Update Android System WebView to use ZotLit Reader",
  );
  expect(notices[0]?.message).toContain(
    `This device has Android System WebView 120. ZotLit Reader needs version ${androidWebView} or later.`,
  );
  expect(piece).not.toHaveBeenCalled();
  expect(registerView).not.toHaveBeenCalled();
  expect(reader.api).toBeUndefined();
  expect(() => reader.services).toThrow("Plugin not loaded");
});
