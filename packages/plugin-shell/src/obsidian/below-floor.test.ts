import type { PluginManifest } from "obsidian";
import { afterEach, expect, it, vi } from "vitest";

import {
  Notice,
  resetMockPlatform,
  setMockPlatform,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { DOCS_SITE_URL } from "@zotlit/plugin-kernel/constants.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import type { BelowFloorHost } from "./below-floor.ts";
import {
  belowFloorNotice,
  belowFloorReport,
  belowFloorStart,
} from "./below-floor.ts";
import type { ShellEntryPlugin } from "./entry.ts";

const FLOOR = { androidWebView: "133", ios: "18.6" };

const UA = {
  iphoneSe186:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148  obsidian/1.15.1",
  iphone175:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148  obsidian/1.15.1",
  ipad1851:
    "Mozilla/5.0 (iPad; CPU OS 18_5_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148  obsidian/1.15.1",
  ipadAsMac:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)  obsidian/1.15.1",
  iphone1810:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_10 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148  obsidian/1.15.1",
  emulator133:
    "Mozilla/5.0 (Linux; Android 16; sdk_gphone64_arm64 Build/BP22.250124.009; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/133.0.6943.0 Mobile Safari/537.36  obsidian/1.15.1",
  android120:
    "Mozilla/5.0 (Linux; Android 10; K; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.6099.230 Mobile Safari/537.36  obsidian/1.15.1",
};

const HOST: BelowFloorHost = {
  plugin: "ZotLit Reader",
  version: "1.0.0",
  obsidian: "1.15.1",
  userAgent: UA.android120,
};

const GUIDE = `${DOCS_SITE_URL}/docs/how-to/older-phone-or-tablet`;

afterEach(() => {
  vi.unstubAllGlobals();
  resetMockPlatform();
});

it.each([
  ["android", UA.android120, { kind: "update", found: "120", needed: "133" }],
  [
    "android",
    UA.emulator133,
    { kind: "unexplained", found: "133", needed: "133" },
  ],
  [
    "android",
    "Mozilla/5.0 (Linux; Android 16; wv)",
    { kind: "unexplained", found: null, needed: "133" },
  ],
  ["ios", UA.iphone175, { kind: "update", found: "17.5", needed: "18.6" }],
  ["ios", UA.ipad1851, { kind: "update", found: "18.5.1", needed: "18.6" }],
  [
    "ios",
    UA.iphoneSe186,
    { kind: "unexplained", found: "18.6", needed: "18.6" },
  ],
  [
    "ios",
    UA.iphone1810,
    { kind: "unexplained", found: "18.10", needed: "18.6" },
  ],
  ["ios", UA.ipadAsMac, { kind: "unexplained", found: null, needed: "18.6" }],
] as const)(
  "reads the version from the user agent of %s: %s",
  (platform, userAgent, expected) => {
    expect(belowFloorReport(platform, userAgent, FLOOR)).toEqual({
      platform,
      ...expected,
    });
  },
);

it("keeps the Obsidian app meaning on desktop", () => {
  expect(belowFloorReport("desktop", "Electron/18.0.0", FLOOR)).toEqual({
    kind: "desktop",
  });
});

function run(content: ReturnType<typeof belowFloorNotice>, label: string) {
  const action = content.actions?.find((each) => each.label === label);
  if (!action) throw new Error(`No action ${label}`);
  action.run();
}

it("asks an Android device below the floor to update Android System WebView", () => {
  const open = vi.fn();
  vi.stubGlobal("open", open);
  const content = belowFloorNotice(
    belowFloorReport("android", UA.android120, FLOOR),
    HOST,
  );

  expect(content.title).toBe(
    "Update Android System WebView to use ZotLit Reader",
  );
  expect(content.lines).toEqual([
    "This device has Android System WebView 120. ZotLit Reader needs version 133 or later.",
    "1. In Google Play, update Android System WebView.",
    "2. Close Obsidian fully, then open it again.",
    "If this device cannot install the update, use ZotLit Reader in Obsidian on a computer.",
  ]);
  expect(content.actions?.map(({ label }) => label)).toEqual([
    "Open Google Play",
    "Open guide",
  ]);
  run(content, "Open Google Play");
  run(content, "Open guide");
  expect(open.mock.calls).toEqual([
    [
      "https://play.google.com/store/apps/details?id=com.google.android.webview",
    ],
    [`${GUIDE}#update-android`],
  ]);
});

it("asks an iPhone below the floor to update iOS", () => {
  const open = vi.fn();
  vi.stubGlobal("open", open);
  const content = belowFloorNotice(
    belowFloorReport("ios", UA.iphone175, FLOOR),
    { ...HOST, plugin: "ZotLit", userAgent: UA.iphone175 },
  );

  expect(content.title).toBe("Update iOS to use ZotLit");
  expect(content.lines).toEqual([
    "This device has iOS 17.5. ZotLit needs iOS 18.6 or later.",
    "1. In Settings → General → Software Update, install iOS 18.6 or later.",
    "2. Close Obsidian fully, then open it again.",
    "If this device cannot install the update, use ZotLit in Obsidian on a computer.",
  ]);
  expect(content.actions?.map(({ label }) => label)).toEqual(["Open guide"]);
  run(content, "Open guide");
  expect(open).toHaveBeenCalledWith(`${GUIDE}#update-ios`);
});

it("asks for no update at the floor and copies the details for a help request", async () => {
  const open = vi.fn();
  const written = Promise.resolve();
  const writeText = vi.fn(() => written);
  vi.stubGlobal("open", open);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const host = { ...HOST, userAgent: UA.emulator133 };
  const content = belowFloorNotice(
    belowFloorReport("android", UA.emulator133, FLOOR),
    host,
  );

  expect(content.title).toBe("ZotLit Reader could not start on this device");
  expect(content.lines).toEqual([
    "This device has Android System WebView 133, which ZotLit Reader supports.",
    "To ask for help, copy the details of this device and paste them into your question.",
  ]);
  expect(content.actions?.map(({ label }) => label)).toEqual([
    "Copy details",
    "Get help",
  ]);
  const shown = Notice.instances.length;
  run(content, "Copy details");
  await written;
  expect(Notice.instances).toHaveLength(shown + 1);
  expect(writeText).toHaveBeenCalledWith(
    [
      "ZotLit Reader 1.0.0 could not start.",
      "Obsidian: 1.15.1",
      "Platform: android",
      "Found: Android System WebView 133",
      "Needed: Android System WebView 133 or later",
      `User agent: ${UA.emulator133}`,
    ].join("\n"),
  );
  const copied = Notice.instances[shown]!;
  expect(copied.message).toBe(
    "Details copied.\nSelect Get help, then paste the details into your question.",
  );
  copied.buttons
    .find(({ text }) => text === "Get help")!
    .callback(stubService<MouseEvent>("MouseEvent", {}));
  run(content, "Get help");
  expect(open.mock.calls).toEqual([
    [`${GUIDE}#get-help`],
    [`${GUIDE}#get-help`],
  ]);
});

it("shows the details and records the failure when the copy fails", async () => {
  using warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const denied = new DOMException(
    "Write permission denied.",
    "NotAllowedError",
  );
  vi.stubGlobal("navigator", {
    clipboard: { writeText: () => Promise.reject(denied) },
  });
  const host = { ...HOST, userAgent: UA.emulator133 };
  const content = belowFloorNotice(
    belowFloorReport("android", UA.emulator133, FLOOR),
    host,
  );
  const shown = Notice.instances.length;

  run(content, "Copy details");

  await vi.waitFor(() => expect(Notice.instances).toHaveLength(shown + 1));
  const failed = Notice.instances[shown]!;
  expect(failed.message).toBe(
    [
      "Could not copy the details.",
      "Take a screenshot of the details below, select Get help, then attach the screenshot to your question.",
      "ZotLit Reader 1.0.0 could not start.",
      "Obsidian: 1.15.1",
      "Platform: android",
      "Found: Android System WebView 133",
      "Needed: Android System WebView 133 or later",
      `User agent: ${UA.emulator133}`,
    ].join("\n"),
  );
  expect(failed.buttons.map(({ text }) => text)).toEqual(["Get help"]);
  expect(warn).toHaveBeenCalledWith(
    "Could not copy the details of a below-floor start",
    denied,
  );
});

it("tells how to check the iOS version when the device does not report it", () => {
  const content = belowFloorNotice(
    belowFloorReport("ios", UA.ipadAsMac, FLOOR),
    { ...HOST, userAgent: UA.ipadAsMac },
  );

  expect(content.title).toBe("ZotLit Reader could not start on this device");
  expect(content.lines?.[0]).toBe(
    "This device did not report its iOS version. ZotLit Reader needs iOS 18.6 or later. To check your version, open Settings → General → About.",
  );
});

it("shows the notice for the platform and user agent of the running app", async () => {
  setMockPlatform({ isDesktopApp: false, isMobile: true, isIosApp: true });
  vi.stubGlobal("navigator", { userAgent: UA.iphone175 });
  const plugin = stubService<ShellEntryPlugin>("Plugin", {
    manifest: stubService<PluginManifest>("PluginManifest", {
      name: "ZotLit",
      version: "2.3.0",
    }),
  });
  const shown = Notice.instances.length;

  await expect(belowFloorStart(FLOOR)(plugin)).resolves.toBeUndefined();

  const [notice] = Notice.instances.slice(shown);
  expect(notice?.message).toContain(
    m.notice_below_floor_ios_found({
      plugin: "ZotLit",
      found: "17.5",
      needed: FLOOR.ios,
    }),
  );
  expect(notice?.buttons.map(({ text }) => text)).toEqual(["Open guide"]);
});

it("links the desktop notice to the installer guide", () => {
  const open = vi.fn();
  vi.stubGlobal("open", open);
  const content = belowFloorNotice({ kind: "desktop" }, HOST);

  expect(content.title).toBe("Update Obsidian to use ZotLit Reader");
  run(content, "Open guide");
  expect(open).toHaveBeenCalledWith(
    `${DOCS_SITE_URL}/docs/how-to/update-obsidian-installer`,
  );
});
