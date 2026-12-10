import { Platform } from "obsidian";

import type { BaseNotice } from "@zotlit/obsidian-kit/notice.ts";
import { ZOTLIT_FLOOR } from "@zotlit/plugin-kernel/worker/zotlit-floor.ts";
import { shellEntry } from "@zotlit/plugin-shell/obsidian/entry.ts";
import { fillWindow } from "@zotlit/plugin-shell/obsidian/floor.ts";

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
    if (
      !(await fillWindow(ZOTLIT_FLOOR, async () =>
        (await import("virtual:floor-piece")).default(),
      ))
    )
      return (await import("./obsidian/below-floor.ts")).start;
    const start = await body.load();
    if (__DEV__) {
      const { withMobileFixtureSetup } =
        await import("./obsidian/mobile-fixture-setup.ts");
      return withMobileFixtureSetup(start);
    }
    return start;
  },
  "layout-ready",
  body.linkActions,
) {
  async showInstallerUpdateNotice(): Promise<BaseNotice> {
    return (await import("./zt-body.ts")).showInstallerUpdateNotice();
  }
}
