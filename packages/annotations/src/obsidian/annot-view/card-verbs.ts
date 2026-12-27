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

type CopiedCard = Pick<AnnotationRecord, "text" | "comment" | "tags">;

export function losesOnlyCopy(unsent: UnsentStatus | null): boolean {
  const keeps = unsent?.kind === "refused" && unsent.wish === "delete";
  return unsent !== null && unsent.onlyCopy && !keeps;
}

export function giveUpUnsent(
  card: CopiedCard,
  unsent: UnsentStatus | null,
  { app, giveUp }: { app: App; giveUp: () => void },
): void {
  if (!losesOnlyCopy(unsent)) {
    giveUp();
    return;
  }
  const everything = [
    { text: card.text, comment: null, tags: [] },
    { text: null, comment: card.comment, tags: [] },
    { text: null, comment: null, tags: card.tags },
  ];
  void confirm(
    {
      ...(unsent?.kind === "deleted-in-zotero"
        ? {
            title: m.annot_view_delete_confirm_title(),
            action: m.annot_view_delete_confirm_action(),
          }
        : {
            title: m.annot_view_unsent_discard_title(),
            action: m.annot_view_conflict_discard(),
          }),
      content: unsent?.mayHaveArrived
        ? m.annot_view_unsent_discard_unknown()
        : m.annot_view_unsent_discard_content(),
      destructive: true,
      beside: copyHelp(everything),
    },
    app,
  ).then((confirmed) => {
    if (confirmed) giveUp();
  });
}

export const copyHelp = (cards: readonly CopiedCard[]) =>
  copiedText(cards) === ""
    ? []
    : [
        {
          label: m.annot_view_unsent_copy_text(),
          run: () => void copyText(cards),
        },
      ];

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
