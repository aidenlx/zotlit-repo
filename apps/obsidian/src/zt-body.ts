import { BaseNotice } from "@zotlit/obsidian-kit/notice.ts";
import { installerNotice } from "@zotlit/plugin-shell/obsidian/installer-notice.ts";
import { shellStart } from "@zotlit/plugin-shell/obsidian/plugin.ts";

import { host } from "./host.ts";
import { linkActions } from "./obsidian/link-actions.ts";

export function showInstallerUpdateNotice(): BaseNotice {
  return new BaseNotice(installerNotice("ZotLit"), 0);
}

export const start = shellStart(host, {
  linkActions,
});
