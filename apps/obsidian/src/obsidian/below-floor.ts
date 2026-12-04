import { Platform } from "obsidian";

import { BaseNotice } from "@zotlit/obsidian-kit/notice.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { StartShell } from "@zotlit/plugin-shell/obsidian/entry.ts";

function belowFloorText(): string {
  if (Platform.isAndroidApp) return m.notice_below_floor_android();
  if (Platform.isIosApp) return m.notice_below_floor_ios();
  return m.notice_below_floor_other();
}

export const start: StartShell = async () => {
  new BaseNotice(
    { title: m.notice_below_floor_title(), lines: [belowFloorText()] },
    0,
  );
  return undefined;
};
