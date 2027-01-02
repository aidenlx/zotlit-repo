import type { ZoteroFilesError } from "#core/zotero-files/refusal.ts";

import { noticeList } from "@zotlit/obsidian-kit/notice.ts";
import type { NoticeContent } from "@zotlit/obsidian-kit/notice.ts";

export const zoteroFilesNotice = (
  title: string,
  error: ZoteroFilesError,
): NoticeContent => ({
  title,
  lines:
    error._tag === "ZoteroDownloadCancelled"
      ? [error.message]
      : error.groups.flatMap(({ text, subjects }) =>
          noticeList(text, subjects),
        ),
});
