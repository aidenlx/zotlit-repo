import { Platform } from "@zotlit/obsidian-kit/platform.ts";
import { isListed } from "@zotlit/obsidian-kit/plugin-page.ts";
import { shellEntry } from "@zotlit/plugin-shell/obsidian/entry.ts";
import type { ReaderApi } from "@zotlit/reader-api";

import { READER_FLOOR } from "./floor.ts";

import { obsidian, version } from "#package-manifest";

const loadBody = Platform.isDesktopApp
  ? async () => (await import("./body.ts")).start
  : async () => (await import("./mobile/body.ts")).start;

export default class ZotLitReaderPlugin extends shellEntry(
  {
    build: { version, development: __DEV__ },
    listed: isListed("zotlit-reader"),
    minimum: obsidian,
    floor: READER_FLOOR,
    piece: async () => (await import("virtual:floor-piece")).default(),
    belowFloor: async () => (await import("./below-floor.ts")).start,
    load: loadBody,
  },
  "onload",
) {
  declare readonly api: ReaderApi | undefined;
}
