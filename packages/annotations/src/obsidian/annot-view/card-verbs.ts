import type { UnsentStatus } from "#obsidian/annotation-repository/core/model.ts";
import type { AnnotationRecord } from "#obsidian/annotation-repository/service.ts";
import type { App } from "obsidian";

import type { ConfirmOptions } from "@zotlit/obsidian-kit/confirm.ts";
import { confirm } from "@zotlit/obsidian-kit/confirm.ts";
import { BaseNotice } from "@zotlit/obsidian-kit/notice.ts";
import * as toast from "@zotlit/obsidian-kit/toast.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import type { CardBlock } from "./card-controls.ts";
import { copiedText } from "./copied-text.ts";

export function deleteConfirmation(count: number): ConfirmOptions {
  return {
    ...(count > 1
      ? {
          title: m.annot_view_delete_group_confirm_title({ count }),
          content: m.annot_view_delete_group_confirm_content(),
        }
      : {
          title: m.annot_view_delete_confirm_title(),
          content: m.annot_view_delete_confirm_content(),
        }),
    action: m.annot_view_delete_confirm_action(),
    destructive: true,
  };
}

type CopiedCard = Pick<AnnotationRecord, "text" | "comment">;

/** Asks one time before `giveUp` when no other copy of the annotation exists. */
export function giveUpUnsent(
  card: CopiedCard,
  unsent: UnsentStatus | null,
  { app, giveUp }: { app: App; giveUp: () => void },
): void {
  const loses =
    unsent?.kind === "refused" && unsent.wish === "save" && unsent.onlyCopy;
  if (!loses) {
    giveUp();
    return;
  }
  const everything = [
    { text: card.text, comment: null },
    { text: null, comment: card.comment },
  ];
  void confirm(
    {
      title: m.annot_view_unsent_discard_title(),
      content: m.annot_view_unsent_discard_content(),
      action: m.annot_view_conflict_discard(),
      destructive: true,
      ...(copiedText(everything) !== "" && {
        beside: {
          label: m.annot_view_unsent_copy_text(),
          run: () => copyText(everything),
        },
      }),
    },
    app,
  ).then((confirmed) => {
    if (confirmed) giveUp();
  });
}

export function copyText(cards: readonly CopiedCard[]): boolean {
  const text = copiedText(cards);
  if (text === "") return false;
  void toast.promise(navigator.clipboard.writeText(text), {
    success: m.annot_view_copied_text(),
    error: m.annot_view_copy_failed(),
  });
  return true;
}

export function blockedNotice(
  block: CardBlock,
  onAllowEditing: () => void,
): void {
  if (block.action === null) {
    new BaseNotice(block.reason);
    return;
  }
  new BaseNotice({
    title: block.reason,
    actions: [{ label: m.capability_enable_editing(), run: onAllowEditing }],
  });
}
