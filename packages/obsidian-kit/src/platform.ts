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

/** No `disableRedirects`: on iOS it opens a new URLSession, and so a new connection, for each request. */
export interface NativeHttpRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly data?: string;
  readonly responseType: "arraybuffer";
  readonly connectTimeout: number;
  readonly readTimeout: number;
}

export interface NativeHttpAnswer {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly data: unknown;
  /** Android sets it for an answer of 400 and above. */
  readonly error?: boolean;
}

export interface NativeHttp {
  readonly request: (options: NativeHttpRequest) => Promise<NativeHttpAnswer>;
}

export interface AppPage {
  readonly Capacitor?: {
    readonly isPluginAvailable?: (name: string) => boolean;
    readonly Plugins?: {
      readonly CapacitorHttp?: NativeHttp;
      readonly Browser?: InAppBrowser;
      readonly Device?: {
        getInfo(): Promise<{ readonly osVersion: string }>;
      };
    };
  };
}

interface NodePage {
  readonly process?: { readonly versions: { readonly electron?: string } };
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
    (window as NodePage).process?.versions.electron ?? null,
  userAgentForSupport: (): string => navigator.userAgent,
  inAppBrowser: (page: AppPage): InAppBrowser | undefined =>
    page.Capacitor?.Plugins?.Browser,
  nativeHttp: ({ Capacitor }: AppPage): NativeHttp | undefined =>
    Capacitor?.isPluginAvailable?.("CapacitorHttp")
      ? Capacitor.Plugins?.CapacitorHttp
      : undefined,
};

export const Platform = Object.setPrototypeOf(
  ownFacts,
  HostPlatform,
) as ObsidianPlatform & Readonly<typeof ownFacts>;
