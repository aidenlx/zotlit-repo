import * as m from "@zotlit/plugin-messages/messages.ts";

import { communityUrl } from "./docs-url.ts";
import type { NoticeAction } from "./notice.ts";

export const getHelp = (url: string = communityUrl()): NoticeAction => ({
  label: m.notice_get_help(),
  run: () => {
    window.open(url);
  },
});
