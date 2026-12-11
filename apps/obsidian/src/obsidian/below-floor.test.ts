import type { PluginManifest } from "obsidian";
import { afterEach, expect, it, vi } from "vitest";

import {
  Notice,
  resetMockPlatform,
  setMockPlatform,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { ShellEntryPlugin } from "@zotlit/plugin-shell/obsidian/entry.ts";

import { start } from "./below-floor.ts";

import { obsidian } from "#package-manifest";

const { androidWebView, ios } = obsidian.mobileFloor;

afterEach(() => {
  vi.unstubAllGlobals();
  resetMockPlatform();
});

const plugin = stubService<ShellEntryPlugin>("Plugin", {
  manifest: stubService<PluginManifest>("PluginManifest", {
    name: "ZotLit",
    version: "1.0.0",
  }),
});

it.each([
  [
    "isAndroidApp",
    "Mozilla/5.0 (Linux; Android 10; K; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.6099.230 Mobile Safari/537.36",
    m.notice_below_floor_android_found({
      plugin: "ZotLit",
      found: "120",
      needed: androidWebView,
    }),
  ],
  [
    "isIosApp",
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
    m.notice_below_floor_ios_found({
      plugin: "ZotLit",
      found: "17.5",
      needed: ios,
    }),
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
