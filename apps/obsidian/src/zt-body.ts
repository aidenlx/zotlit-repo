import semverGte from "semver/functions/gte";

import { BaseNotice } from "@zotlit/obsidian-kit/notice.ts";
import { installerNotice } from "@zotlit/plugin-shell/obsidian/installer-notice.ts";
import { shellStart } from "@zotlit/plugin-shell/obsidian/plugin.ts";

import { host } from "./host.ts";
import { linkActions } from "./obsidian/link-actions.ts";

export function showInstallerUpdateNotice(): BaseNotice {
  return new BaseNotice(installerNotice("ZotLit"), 0);
}

function assertElectronVersion(): void {
  const version = process.versions.electron;
  if (!version) return;
  if (semverGte(version, __MIN_ELECTRON_VERSION__)) return;

  showInstallerUpdateNotice();
  throw new Error(
    `Obsidian installer is too old (Electron v${version}, required >=v${__MIN_ELECTRON_VERSION__})`,
  );
}

export const start = shellStart(host, {
  preflight: assertElectronVersion,
  linkActions,
});
