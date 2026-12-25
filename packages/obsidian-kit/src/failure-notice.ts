import * as m from "@zotlit/plugin-messages/messages.ts";

import { getHelp } from "./help-action.ts";
import type { NoticeContent } from "./notice.ts";

export const failureWithHelp = (title: string): NoticeContent => ({
  title,
  lines: [m.notice_failed_next()],
  actions: [getHelp()],
});
