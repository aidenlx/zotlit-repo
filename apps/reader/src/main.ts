import { shellEntry } from "@zotlit/plugin-shell/obsidian/entry.ts";
import type { ReaderApi } from "@zotlit/reader-api";

import { READER_FLOOR } from "./floor.ts";

import { obsidian, version } from "#package-manifest";

export default class ZotLitReaderPlugin extends shellEntry(
  {
    build: { version, development: __DEV__ },
    listed: false,
    minimum: obsidian,
    floor: READER_FLOOR,
    piece: async () => (await import("virtual:floor-piece")).default(),
    belowFloor: async () => (await import("./below-floor.ts")).start,
    load: async () => (await import("./body.ts")).start,
  },
  "onload",
) {
  declare readonly api: ReaderApi | undefined;
}
