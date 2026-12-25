import type { EnginePlatform } from "#/core/index.ts";

export function inlineBytes(dataUrl: string): Uint8Array {
  return Uint8Array.from(
    atob(dataUrl.slice(dataUrl.indexOf(",") + 1)),
    (char) => char.charCodeAt(0),
  );
}

export const TEST_PLATFORM: EnginePlatform = {
  isIosApp: false,
  isAndroidApp: false,
  isMacOS: false,
  isWin: false,
  isLinux: true,
};
