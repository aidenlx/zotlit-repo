import { existsSync } from "node:fs";
import { createRequire } from "node:module";

export const ELECTRON_MISSING =
  "no Electron binary. Run `node node_modules/electron/install.js` in packages/scripts, or set ZOTLIT_TEST_ELECTRON_PATH.";

export function installedElectron(): string | null {
  try {
    const binary: unknown = createRequire(import.meta.url)("electron");
    return typeof binary === "string" && existsSync(binary) ? binary : null;
  } catch {
    return null;
  }
}
