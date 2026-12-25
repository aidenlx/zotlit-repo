import type { PluginManifest } from "obsidian";
import { apiVersion } from "obsidian";

import { docsUrl } from "@zotlit/obsidian-kit/docs-url.ts";
import { getHelp } from "@zotlit/obsidian-kit/help-action.ts";
import type {
  NoticeAction,
  NoticeContent,
} from "@zotlit/obsidian-kit/notice.ts";
import { BaseNotice, noticeSteps } from "@zotlit/obsidian-kit/notice.ts";
import { Platform } from "@zotlit/obsidian-kit/platform.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import type { StartShell } from "./entry.ts";
import type { HostFloor, HostVersion } from "./host-version.ts";
import { hostVersion, isAtFloor } from "./host-version.ts";
import { installerNotice } from "./installer-notice.ts";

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

export interface SupportHost {
  readonly plugin: string;
  readonly version: string;
  readonly obsidian: string;
  readonly userAgentForSupport: string;
}

export function belowFloorReport({
  platform,
  found,
  needed,
}: HostVersion): BelowFloorReport {
  if (platform === "desktop") return { kind: "desktop" };
  return found !== null && !isAtFloor({ found, needed })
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

export const startDetails = (
  { plugin, version, obsidian, userAgentForSupport }: SupportHost,
  facts: readonly string[],
): string =>
  [
    `${plugin} ${version} could not start.`,
    `Obsidian: ${obsidian}`,
    ...facts,
    `User agent: ${userAgentForSupport}`,
  ].join("\n");

export function belowFloorDetails(
  report: Exclude<BelowFloorReport, { kind: "desktop" }>,
  host: SupportHost,
): string {
  const component = COMPONENT[report.platform];
  return startDetails(host, [
    `Platform: ${report.platform}`,
    `Found: ${report.found === null ? "unknown" : `${component} ${report.found}`}`,
    `Needed: ${component} ${report.needed} or later`,
  ]);
}

export function belowFloorNotice(
  report: BelowFloorReport,
  host: SupportHost,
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
  return noticeWithDetails({
    title: m.notice_below_floor_failed_title({ plugin }),
    lines: [
      found === null
        ? messages.unknown({ plugin, needed })
        : messages.supported({ plugin, found }),
      m.notice_below_floor_ask_help(),
    ],
    details: belowFloorDetails(report, host),
    help: getHelp(docsUrl(`${GUIDE}#get-help`)),
  });
}

export function noticeWithDetails({
  title,
  lines,
  details,
  help,
}: Pick<NoticeContent, "title" | "lines"> & {
  readonly details: string;
  readonly help: NoticeAction;
}): NoticeContent {
  return {
    title,
    lines,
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
                  actions: [help],
                },
                0,
              );
            },
            (error: unknown) => {
              // oxlint-disable-next-line effecttsgo/global-console, zotlit-logging/effect-logging-only -- the below-floor notice runs without the plugin's Effect logger
              console.warn(
                "Could not copy the details of a failed start",
                error,
              );
              new BaseNotice(
                {
                  title: m.notice_below_floor_copy_failed(),
                  lines: [
                    m.notice_below_floor_copy_failed_next(),
                    ...details.split("\n"),
                  ],
                  actions: [help],
                },
                0,
              );
            },
          );
        },
      },
      help,
    ],
  };
}

export const supportHost = ({
  name,
  version,
}: Pick<PluginManifest, "name" | "version">): SupportHost => ({
  plugin: name,
  version,
  obsidian: apiVersion,
  userAgentForSupport: Platform.userAgentForSupport(),
});

export function belowFloorStart(floor: HostFloor): StartShell {
  return async (plugin) => {
    const report = belowFloorReport(await hostVersion(floor));
    new BaseNotice(belowFloorNotice(report, supportHost(plugin.manifest)), 0);
    return undefined;
  };
}
