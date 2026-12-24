import { afterEach, expect, it, vi } from "vitest";

import {
  Notice,
  resetMockPlatform,
  setMockPlatform,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { DOCS_SITE_URL } from "@zotlit/plugin-kernel/constants.ts";

import type { BelowFloorHost } from "./below-floor.ts";
import {
  belowFloorNotice,
  belowFloorReport,
  belowFloorStart,
} from "./below-floor.ts";
import type { ShellEntryPlugin } from "./entry.ts";

const FLOOR = { androidWebView: "149", ios: "26.2" };

const UA = {
  ipadAsMac:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)  obsidian/1.15.1",
  iphone187:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148  obsidian/1.16.2",
  emulator149:
    "Mozilla/5.0 (Linux; Android 17; sdk_gphone64_arm64; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/149.0.7827.0 Mobile Safari/537.36  obsidian/1.15.1",
  android120:
    "Mozilla/5.0 (Linux; Android 10; K; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.6099.230 Mobile Safari/537.36  obsidian/1.15.1",
};

const HOST: BelowFloorHost = {
  plugin: "ZotLit Reader",
  version: "1.0.0",
  obsidian: "1.15.1",
  userAgentForSupport: UA.android120,
};

const GUIDE = `${DOCS_SITE_URL}/docs/how-to/older-phone-or-tablet`;

afterEach(() => {
  vi.unstubAllGlobals();
  resetMockPlatform();
});

it.each([
  ["android", "120", "update"],
  ["android", "149", "unexplained"],
  ["android", null, "unexplained"],
  ["ios", "26.1.1", "update"],
  ["ios", "26.2", "unexplained"],
  ["ios", "26.10", "unexplained"],
  ["ios", null, "unexplained"],
] as const)("compares %s %s with the floor", (platform, found, kind) => {
  expect(belowFloorReport(platform, found, FLOOR)).toEqual({
    kind,
    platform,
    found,
    needed: platform === "android" ? "149" : "26.2",
  });
});

it.each([
  [
    "iPhone",
    {
      platform: { isIosApp: true },
      userAgent: UA.iphone187,
      version: "iOS 26.1",
    },
  ],
  [
    "iPad",
    {
      platform: { isIosApp: true },
      userAgent: UA.ipadAsMac,
      version: "iOS 26.1",
    },
  ],
  [
    "Android phone",
    {
      platform: { isAndroidApp: true },
      userAgent: UA.android120,
      version: "Android System WebView 120",
    },
  ],
])(
  "shows the true version of an %s",
  async (_, { platform, userAgent, version }) => {
    setMockPlatform({ isDesktopApp: false, isMobile: true, ...platform });
    vi.stubGlobal("navigator", { userAgent });
    vi.stubGlobal("window", {
      Capacitor: {
        Plugins: { Device: { getInfo: async () => ({ osVersion: "26.1" }) } },
      },
    });
    const shown = Notice.instances.length;

    await belowFloorStart(FLOOR)(
      stubService<ShellEntryPlugin>("Plugin", {
        manifest: stubService<ShellEntryPlugin["manifest"]>("Manifest", {
          name: "ZotLit Reader",
          version: "1.0.0",
        }),
      }),
    );

    expect(Notice.instances[shown]!.message).toContain(
      `This device has ${version}. ZotLit Reader needs`,
    );
  },
);

it("gives the installer steps on a computer, where the updater of Obsidian cannot help", () => {
  const content = belowFloorNotice({ kind: "desktop" }, HOST);
  expect(content.title).toBe("Update Obsidian to use ZotLit Reader");
  expect(content.lines).toContain("1. Download the latest Obsidian installer.");
  expect(content.actions?.map(({ label }) => label)).toEqual([
    "Learn more",
    "Download Obsidian",
  ]);
});

function run(content: ReturnType<typeof belowFloorNotice>, label: string) {
  const action = content.actions?.find((each) => each.label === label);
  if (!action) throw new Error(`No action ${label}`);
  action.run();
}

it("asks for no update at the floor and copies the details for a help request", async () => {
  const open = vi.fn();
  const written = Promise.resolve();
  const writeText = vi.fn(() => written);
  vi.stubGlobal("open", open);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const host = { ...HOST, userAgentForSupport: UA.emulator149 };
  const content = belowFloorNotice(
    belowFloorReport("android", "149", FLOOR),
    host,
  );

  expect(content.title).toBe("ZotLit Reader could not start on this device");
  expect(content.lines).toEqual([
    "This device has Android System WebView 149, which ZotLit Reader supports.",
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
      "Found: Android System WebView 149",
      "Needed: Android System WebView 149 or later",
      `User agent: ${UA.emulator149}`,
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
  const host = { ...HOST, userAgentForSupport: UA.emulator149 };
  const content = belowFloorNotice(
    belowFloorReport("android", "149", FLOOR),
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
      "Found: Android System WebView 149",
      "Needed: Android System WebView 149 or later",
      `User agent: ${UA.emulator149}`,
    ].join("\n"),
  );
  expect(failed.buttons.map(({ text }) => text)).toEqual(["Get help"]);
  expect(warn).toHaveBeenCalledWith(
    "Could not copy the details of a below-floor start",
    denied,
  );
});
