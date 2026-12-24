import { docsUrl } from "@zotlit/obsidian-kit/docs-url.ts";
import type { NoticeContent } from "@zotlit/obsidian-kit/notice.ts";
import { noticeSteps } from "@zotlit/obsidian-kit/notice.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

/** For a computer whose installer is too old: the updater of Obsidian replaces the app and leaves Electron as it is. */
export function installerNotice(plugin: string): NoticeContent {
  return {
    title: m.notice_installer_update_needed({ plugin }),
    lines: [
      m.notice_installer_update_explanation({ plugin }),
      ...noticeSteps([
        m.notice_installer_update_step_download(),
        m.notice_installer_update_step_close(),
        m.notice_installer_update_step_run(),
      ]),
      m.notice_installer_update_no_uninstall(),
    ],
    actions: [
      {
        label: m.notice_installer_update_learn_more(),
        run: () => {
          window.open(docsUrl("/docs/how-to/update-obsidian-installer"));
        },
      },
      {
        label: m.notice_installer_update_download(),
        run: () => {
          window.open("https://obsidian.md/download");
        },
      },
    ],
  };
}
