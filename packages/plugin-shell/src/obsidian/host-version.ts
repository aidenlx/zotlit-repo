import { Platform } from "@zotlit/obsidian-kit/platform.ts";

/** The `obsidian` field of the plugin's package.json. */
export interface HostFloor {
  readonly minElectronVersion: string;
  readonly mobileFloor: {
    readonly androidWebView: string;
    readonly ios: string;
  };
}

export interface HostVersion {
  readonly platform: "desktop" | "android" | "ios";
  readonly found: string | null;
  readonly needed: string;
}

export async function hostVersion({
  minElectronVersion,
  mobileFloor,
}: HostFloor): Promise<HostVersion> {
  if (Platform.isAndroidApp)
    return {
      platform: "android",
      found: Platform.androidWebViewVersion(),
      needed: mobileFloor.androidWebView,
    };
  if (Platform.isIosApp)
    return {
      platform: "ios",
      found: await Platform.iosVersion(),
      needed: mobileFloor.ios,
    };
  return {
    platform: "desktop",
    found: Platform.electronVersion(),
    needed: minElectronVersion,
  };
}

export function isAtFloor({
  found,
  needed,
}: Pick<HostVersion, "found" | "needed">): boolean {
  if (found === null) return false;
  const have = found.split(".").map(Number);
  const need = needed.split(".").map(Number);
  for (let index = 0; index < need.length; index++) {
    const difference = (have[index] ?? 0) - (need[index] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return true;
}
