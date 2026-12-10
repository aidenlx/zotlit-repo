import { readFileSync } from "node:fs";
import type { App, PluginManifest } from "obsidian";
import { afterEach, expect, it, vi } from "vitest";

import {
  Notice,
  resetMockPlatform,
  setMockPlatform,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/reader-messages/messages.ts";

const piece = vi.hoisted(() => vi.fn(() => ""));
vi.mock("virtual:floor-piece", () => ({ default: piece }));

const json = (path: string) =>
  JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8")) as Record<
    string,
    unknown
  >;

afterEach(() => {
  vi.unstubAllGlobals();
  resetMockPlatform();
});

it("names the Mobile floor of the package in the below-floor notice", () => {
  const { androidWebView, ios } = (
    json("../package.json").obsidian as {
      mobileFloor: { androidWebView: string; ios: string };
    }
  ).mobileFloor;
  const en = json("../../../messages/en.json");
  expect(en.reader_below_floor_android).toContain(`WebView ${androidWebView} `);
  expect(en.reader_below_floor_ios).toContain(`iOS ${ios} `);
});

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
  const plugin = new ZotLitReaderPlugin(app, manifest);
  const registerView = vi.fn();
  Object.assign(plugin, { registerView });
  const shown = Notice.instances.length;

  await expect(plugin.onload()).resolves.toBeUndefined();

  expect(Notice.instances.slice(shown).map(({ message }) => message)).toEqual([
    [m.reader_below_floor_title(), m.reader_below_floor_android()].join("\n"),
  ]);
  expect(piece).not.toHaveBeenCalled();
  expect(registerView).not.toHaveBeenCalled();
  expect(plugin.api).toBeUndefined();
  expect(() => plugin.services).toThrow("Plugin not loaded");
});
