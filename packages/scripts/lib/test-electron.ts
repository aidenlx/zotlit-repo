import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

export const ELECTRON_MISSING =
  "no Electron binary. Run `node node_modules/electron/install.js` in apps/obsidian, or set ZOTLIT_TEST_ELECTRON_PATH.";

export function installedElectron(root: string): string | null {
  try {
    const binary: unknown = createRequire(
      join(root, "apps/obsidian/package.json"),
    )("electron");
    return typeof binary === "string" && existsSync(binary) ? binary : null;
  } catch {
    return null;
  }
}
