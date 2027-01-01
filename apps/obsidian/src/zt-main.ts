import type { BaseNotice } from "@zotlit/obsidian-kit/notice.ts";
import { Platform } from "@zotlit/obsidian-kit/platform.ts";
import { isListed } from "@zotlit/obsidian-kit/plugin-page.ts";
import { ZOTLIT_FLOOR } from "@zotlit/plugin-kernel/worker/zotlit-floor.ts";
import { shellEntry } from "@zotlit/plugin-shell/obsidian/entry.ts";

import { linkActions, mobileLinkActions } from "./obsidian/link-actions.ts";
import "./zt-main.css";

import { obsidian, version } from "#package-manifest";

const body = Platform.isDesktopApp
  ? {
      load: async () => (await import("./zt-body.ts")).start,
      linkActions,
    }
  : {
      load: async () => (await import("./mobile/body.ts")).start,
      linkActions: mobileLinkActions,
    };

export default class ZotLitPlugin extends shellEntry(
  {
    build: { version, development: __DEV__ },
    listed: isListed("zotlit"),
    minimum: obsidian,
    floor: ZOTLIT_FLOOR,
    piece: async () => (await import("virtual:floor-piece")).default(),
    belowFloor: async () => (await import("./obsidian/below-floor.ts")).start,
    load: async () => {
      const start = await body.load();
      if (__DEV__) {
        const { withMobileFixtureSetup } =
          await import("./obsidian/mobile-fixture-setup.ts");
        return withMobileFixtureSetup(start);
      }
      return start;
    },
  },
  "layout-ready",
  body.linkActions,
) {
  async showInstallerUpdateNotice(): Promise<BaseNotice> {
    return (await import("./zt-body.ts")).showInstallerUpdateNotice();
  }
}
