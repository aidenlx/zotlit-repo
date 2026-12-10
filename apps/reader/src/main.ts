import { shellEntry } from "@zotlit/plugin-shell/obsidian/entry.ts";
import { fillWindow } from "@zotlit/plugin-shell/obsidian/floor.ts";
import type { ReaderApi } from "@zotlit/reader-api";

import { READER_FLOOR } from "./floor.ts";
import "./main.css";

export default class ZotLitReaderPlugin extends shellEntry(async () => {
  if (
    !(await fillWindow(READER_FLOOR, async () =>
      (await import("virtual:floor-piece")).default(),
    ))
  )
    return (await import("./below-floor.ts")).start;
  return (await import("./body.ts")).start;
}, "onload") {
  declare readonly api: ReaderApi | undefined;
}
