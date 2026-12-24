import { apiVersion, Platform } from "obsidian";

import { regex } from "@zotlit/config/regex";
import { docsUrl } from "@zotlit/obsidian-kit/docs-url.ts";
import type {
  NoticeAction,
  NoticeContent,
} from "@zotlit/obsidian-kit/notice.ts";
import { BaseNotice, noticeSteps } from "@zotlit/obsidian-kit/notice.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import type { StartShell } from "./entry.ts";
import { installerNotice } from "./installer-notice.ts";

export interface MobileFloor {
  readonly androidWebView: string;
  readonly ios: string;
}

type Mobile = "android" | "ios";

export type BelowFloorReport =
  | { readonly kind: "desktop" }
  | {
      readonly kind: "update";
      readonly platform: Mobile;
      readonly found: string;
      readonly needed: string;
    }
  | {
      readonly kind: "unexplained";
      readonly platform: Mobile;
      readonly found: string | null;
      readonly needed: string;
    };

export interface BelowFloorHost {
  readonly plugin: string;
  readonly version: string;
  readonly obsidian: string;
  readonly userAgent: string;
}

interface AppWindow {
  readonly Capacitor?: {
    readonly Plugins?: {
      readonly Device?: {
        getInfo(): Promise<{ readonly osVersion: string }>;
      };
    };
  };
}

const WEBVIEW_VERSION = regex("Chrome/(?<version>\\d+)");

/** The user agent of an iPhone stays at iOS 18.7 on later versions, and an iPad reports a Mac. */
async function foundVersion(
  platform: Mobile,
  userAgent: string,
): Promise<string | null> {
  if (platform === "android")
    return WEBVIEW_VERSION.exec(userAgent)?.groups.version ?? null;
  const device = (window as AppWindow).Capacitor?.Plugins?.Device;
  return (await device?.getInfo())?.osVersion ?? null;
}

function isBelow(found: string, needed: string): boolean {
  const have = found.split(".").map(Number);
  const need = needed.split(".").map(Number);
  for (let index = 0; index < need.length; index++) {
    const difference = (have[index] ?? 0) - (need[index] ?? 0);
    if (difference !== 0) return difference < 0;
  }
  return false;
}

export function belowFloorReport(
  platform: Mobile,
  found: string | null,
  floor: MobileFloor,
): Exclude<BelowFloorReport, { kind: "desktop" }> {
  const needed = platform === "android" ? floor.androidWebView : floor.ios;
  return found !== null && isBelow(found, needed)
    ? { kind: "update", platform, found, needed }
    : { kind: "unexplained", platform, found, needed };
}

const GUIDE = "/docs/how-to/older-phone-or-tablet";
const GOOGLE_PLAY_WEBVIEW =
  "https://play.google.com/store/apps/details?id=com.google.android.webview";

const COMPONENT: Record<Mobile, string> = {
  android: "Android System WebView",
  ios: "iOS",
};

const PLATFORM_MESSAGES = {
  android: {
    title: m.notice_below_floor_android_title,
    found: m.notice_below_floor_android_found,
    update: m.notice_below_floor_android_step_update,
    supported: m.notice_below_floor_android_supported,
    unknown: m.notice_below_floor_android_unknown,
  },
  ios: {
    title: m.notice_below_floor_ios_title,
    found: m.notice_below_floor_ios_found,
    update: m.notice_below_floor_ios_step_update,
    supported: m.notice_below_floor_ios_supported,
    unknown: m.notice_below_floor_ios_unknown,
  },
} satisfies Record<Mobile, unknown>;

function opens(label: string, url: string): NoticeAction {
  return {
    label,
    run: () => {
      window.open(url);
    },
  };
}

const getHelp = (): NoticeAction =>
  opens(m.notice_below_floor_get_help(), docsUrl(`${GUIDE}#get-help`));

export function belowFloorDetails(
  report: Exclude<BelowFloorReport, { kind: "desktop" }>,
  host: BelowFloorHost,
): string {
  const component = COMPONENT[report.platform];
  return [
    `${host.plugin} ${host.version} could not start.`,
    `Obsidian: ${host.obsidian}`,
    `Platform: ${report.platform}`,
    `Found: ${report.found === null ? "unknown" : `${component} ${report.found}`}`,
    `Needed: ${component} ${report.needed} or later`,
    `User agent: ${host.userAgent}`,
  ].join("\n");
}

export function belowFloorNotice(
  report: BelowFloorReport,
  host: BelowFloorHost,
): NoticeContent {
  const { plugin } = host;
  if (report.kind === "desktop") return installerNotice(plugin);
  const messages = PLATFORM_MESSAGES[report.platform];
  const { found, needed } = report;
  if (report.kind === "update")
    return {
      title: messages.title({ plugin }),
      lines: [
        messages.found({ plugin, found: report.found, needed }),
        ...noticeSteps([
          messages.update({ needed }),
          m.notice_below_floor_step_restart(),
        ]),
        m.notice_below_floor_cannot_update({ plugin }),
      ],
      actions: [
        ...(report.platform === "android"
          ? [opens(m.notice_below_floor_open_play(), GOOGLE_PLAY_WEBVIEW)]
          : []),
        opens(
          m.notice_below_floor_open_guide(),
          docsUrl(`${GUIDE}#update-${report.platform}`),
        ),
      ],
    };
  const details = belowFloorDetails(report, host);
  return {
    title: m.notice_below_floor_failed_title({ plugin }),
    lines: [
      found === null
        ? messages.unknown({ plugin, needed })
        : messages.supported({ plugin, found }),
      m.notice_below_floor_ask_help(),
    ],
    actions: [
      {
        label: m.notice_below_floor_copy(),
        run: () => {
          void navigator.clipboard.writeText(details).then(
            () => {
              new BaseNotice(
                {
                  title: m.notice_below_floor_copied(),
                  lines: [m.notice_below_floor_copied_next()],
                  actions: [getHelp()],
                },
                0,
              );
            },
            (error: unknown) => {
              // oxlint-disable-next-line effecttsgo/global-console, zotlit-logging/effect-logging-only -- the below-floor notice runs without the plugin's Effect logger
              console.warn(
                "Could not copy the details of a below-floor start",
                error,
              );
              new BaseNotice(
                {
                  title: m.notice_below_floor_copy_failed(),
                  lines: [
                    m.notice_below_floor_copy_failed_next(),
                    ...details.split("\n"),
                  ],
                  actions: [getHelp()],
                },
                0,
              );
            },
          );
        },
      },
      getHelp(),
    ],
  };
}

export function belowFloorStart(floor: MobileFloor): StartShell {
  return async (plugin) => {
    const platform = Platform.isAndroidApp
      ? "android"
      : Platform.isIosApp
        ? "ios"
        : "desktop";
    const { userAgent } = navigator;
    const report: BelowFloorReport =
      platform === "desktop"
        ? { kind: "desktop" }
        : belowFloorReport(
            platform,
            await foundVersion(platform, userAgent),
            floor,
          );
    new BaseNotice(
      belowFloorNotice(report, {
        plugin: plugin.manifest.name,
        version: plugin.manifest.version,
        obsidian: apiVersion,
        userAgent,
      }),
      0,
    );
    return undefined;
  };
}
