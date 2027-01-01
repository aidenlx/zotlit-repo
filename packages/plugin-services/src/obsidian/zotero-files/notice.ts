import type { ZoteroFilesRefused } from "#core/zotero-files/refusal.ts";

import { noticeList } from "@zotlit/obsidian-kit/notice.ts";
import type { NoticeContent } from "@zotlit/obsidian-kit/notice.ts";

export const refusedFilesNotice = (
  title: string,
  refused: ZoteroFilesRefused,
): NoticeContent => ({
  title,
  lines: refused.groups.flatMap(({ text, subjects }) =>
    noticeList(text, subjects),
  ),
});
