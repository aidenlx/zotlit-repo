import type { App } from "obsidian";
import { Modal, setIcon } from "obsidian";

import type {
  PageTarget,
  PassageText,
} from "@zotlit/annotations/obsidian/attachment-open/open-target.ts";
import { passageUri } from "@zotlit/annotations/obsidian/attachment-open/open-target.ts";
import {
  dialogFooter,
  footerButton,
  frameDialog,
} from "@zotlit/obsidian-kit/dialog-frame.ts";
import { cn } from "@zotlit/obsidian-kit/utils.ts";
import { matchSnippet } from "@zotlit/plugin-kernel/match-snippet.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { FileSyncSourceId } from "@zotlit/plugin-services/core/attachment-file/file-sync.ts";
import {
  MARK,
  USER_TEXT,
} from "@zotlit/query-views/obsidian/citing-papers/row.tsx";
import { markdownLink, passageLabel } from "@zotlit/shared/passage-label";

export const NOT_IN_SOURCE: Record<FileSyncSourceId, () => string> = {
  "zotero-storage": () => m.notice_open_mobile_not_in_zotero_storage(),
  "zotlit-cloud": () => m.notice_open_mobile_not_in_cloud(),
  webdav: () => m.notice_open_mobile_not_on_webdav(),
};

export interface PassageView {
  readonly title: string | null;
  readonly passage: PassageText;
  /** Null when the library names no file, so that no source was asked. */
  readonly missingFrom: FileSyncSourceId | null;
  readonly link: string | null;
}

function quotedPassage({ anchor }: PageTarget): PassageText | null {
  const { exact, prefix, suffix, hint } = anchor;
  if (exact === "") return null;
  const before = prefix && `…${prefix}`;
  return {
    text: before + exact + (suffix && `${suffix}…`),
    ranges: [[before.length, before.length + exact.length]],
    page: m.search_view_hit_page_place({ page: hint.pageIndex + 1 }),
  };
}

export const passageOf = (place: PageTarget): PassageText | null =>
  place.passage ?? quotedPassage(place);

export function passageLinkOf(
  { attachmentKey, anchor }: PageTarget,
  { page, text, ranges }: PassageText,
): string | null {
  const uri = passageUri(attachmentKey, anchor);
  const quote = text.slice(ranges[0]?.[0] ?? 0);
  return uri && markdownLink(passageLabel(page, quote), uri);
}

export class PassageDialog extends Modal {
  readonly view: PassageView;
  readonly #copy: (link: string, win: Window) => void;

  constructor(
    app: App,
    view: PassageView,
    copy: (link: string, win: Window) => void,
  ) {
    super(app);
    this.view = view;
    this.#copy = copy;
    this.setTitle(m.passage_view_title());
  }

  copyLink(): void {
    if (this.view.link !== null) this.#copy(this.view.link, this.modalEl.win);
  }

  override onOpen(): void {
    const { contentEl, modalEl, view } = this;
    frameDialog(this);
    modalEl.setAttr("data-zotlit-passage", "");
    const body = contentEl.createDiv({
      cls: cn("zt:flex zt:flex-col zt:gap-3"),
    });
    const head = body.createDiv();
    if (view.title !== null)
      head.createDiv({
        cls: cn(USER_TEXT(), "zt:font-semibold zt:text-foreground"),
        text: view.title,
      });
    head.createDiv({
      cls: cn("zt:text-sm zt:text-muted-foreground"),
      text: view.passage.page,
    });
    const text = body.createDiv({
      cls: cn(USER_TEXT(), "zt:text-foreground zt:select-text"),
      attr: { "data-passage-text": "" },
    });
    const { text: stored, ranges } = view.passage;
    for (const segment of matchSnippet(stored, ranges, Infinity))
      if (segment.marked)
        text.createEl("mark", { cls: MARK(), text: segment.text });
      else text.append(segment.text);
    const why = body.createDiv({
      cls: cn(
        "zt:flex zt:items-start zt:gap-1.5 zt:text-sm zt:text-muted-foreground",
      ),
    });
    setIcon(why.createSpan({ cls: cn("zt:mt-0.5 zt:shrink-0") }), "monitor");
    why.createSpan({
      text:
        view.missingFrom === null
          ? m.search_view_hit_page_without_file()
          : NOT_IN_SOURCE[view.missingFrom](),
    });
    if (view.link !== null)
      footerButton(dialogFooter(this), m.search_view_menu_copy_link(), () =>
        this.copyLink(),
      ).setCta();
  }
}
