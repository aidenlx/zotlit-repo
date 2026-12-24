import type { PlatformInternals } from "obsidian";
import { Platform as HostPlatform } from "obsidian";

import { regex } from "@zotlit/config/regex";
import type { OperatingSystem } from "@zotlit/shared/platform";

interface ListenerHandle {
  readonly remove: () => unknown;
}

interface InAppBrowser {
  readonly open?: (options: { readonly url: string }) => Promise<unknown>;
  readonly close?: () => Promise<unknown>;
  readonly addListener?: (
    event: "browserFinished",
    listener: () => void,
  ) => ListenerHandle | PromiseLike<ListenerHandle>;
}

export interface AppPage {
  readonly process?: { readonly versions: { readonly electron?: string } };
  readonly Capacitor?: {
    readonly Plugins?: {
      readonly Browser?: InAppBrowser;
      readonly Device?: {
        getInfo(): Promise<{ readonly osVersion: string }>;
      };
    };
  };
}

export type ObsidianPlatform = Readonly<
  typeof HostPlatform & PlatformInternals
>;

export function osOf(
  platform: Pick<
    ObsidianPlatform,
    "isWin" | "isMacOS" | "isIosApp" | "isAndroidApp"
  >,
): OperatingSystem {
  if (platform.isIosApp) return "ios";
  if (platform.isAndroidApp) return "android";
  if (platform.isWin) return "win32";
  if (platform.isMacOS) return "darwin";
  return "linux";
}

const WEBVIEW_IN_USER_AGENT = regex("Chrome/(?<version>\\d+)");

const ownFacts = {
  get os(): OperatingSystem {
    return osOf(HostPlatform);
  },
  /** The user agent of an iPhone stays at iOS 18.7 on later versions, and an iPad reports a Mac. */
  async iosVersion(): Promise<string | null> {
    const device = (window as AppPage).Capacitor?.Plugins?.Device;
    return (await device?.getInfo())?.osVersion ?? null;
  },
  androidWebViewVersion(): string | null {
    return (
      WEBVIEW_IN_USER_AGENT.exec(navigator.userAgent)?.groups.version ?? null
    );
  },
  electronVersion: (): string | null =>
    // oxlint-disable-next-line no-restricted-globals -- absent on Mobile, where the answer is null
    (window as AppPage).process?.versions.electron ?? null,
  userAgentForSupport: (): string => navigator.userAgent,
  inAppBrowser: (page: AppPage): InAppBrowser | undefined =>
    page.Capacitor?.Plugins?.Browser,
};

export const Platform = Object.setPrototypeOf(
  ownFacts,
  HostPlatform,
) as ObsidianPlatform & Readonly<typeof ownFacts>;
