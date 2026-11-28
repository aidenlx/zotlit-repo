import { Platform } from "obsidian";

import type { BaseNotice } from "@zotlit/obsidian-kit/notice.ts";
import { shellEntry } from "@zotlit/plugin-shell/obsidian/entry.ts";

import { fillWindow } from "./obsidian/floor.ts";
import { linkActions, mobileLinkActions } from "./obsidian/link-actions.ts";
import "./zt-main.css";

const body = Platform.isDesktopApp
  ? {
      load: async () => (await import("./zt-body.ts")).start,
      linkActions,
    }
  : {
      load: async () => (await import("./obsidian/mobile/body.ts")).start,
      linkActions: mobileLinkActions,
    };

export default class ZotLitPlugin extends shellEntry(
  async () => {
    if (!(await fillWindow()))
      return (await import("./obsidian/below-floor.ts")).start;
    return body.load();
  },
  "layout-ready",
  body.linkActions,
) {
  async showInstallerUpdateNotice(): Promise<BaseNotice> {
    return (await import("./zt-body.ts")).showInstallerUpdateNotice();
  }
}
