import { Platform } from "obsidian";

import { BaseNotice } from "@zotlit/obsidian-kit/notice.ts";
import type { StartShell } from "@zotlit/plugin-shell/obsidian/entry.ts";
import * as m from "@zotlit/reader-messages/messages.ts";

function belowFloorText(): string {
  if (Platform.isAndroidApp) return m.reader_below_floor_android();
  if (Platform.isIosApp) return m.reader_below_floor_ios();
  return m.reader_below_floor_other();
}

export const start: StartShell = async () => {
  new BaseNotice(
    { title: m.reader_below_floor_title(), lines: [belowFloorText()] },
    0,
  );
  return undefined;
};
