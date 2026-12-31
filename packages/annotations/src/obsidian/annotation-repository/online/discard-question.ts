import { Effect } from "effect";
import type { App } from "obsidian";

import type { ConfirmOptions } from "@zotlit/obsidian-kit/confirm.ts";
import { awaitConfirm } from "@zotlit/obsidian-kit/confirm.ts";
import { cn } from "@zotlit/obsidian-kit/utils.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { copyHelp } from "#obsidian/annot-view/card-verbs.ts";

export type DiscardQuestion = {
  readonly title: string;
  readonly words: Parameters<typeof copyHelp>[0];
} & (
  | {
      readonly kind: "annotation";
      readonly name: string;
      readonly reason: string;
      readonly connectLabel: string | null;
    }
  | {
      readonly kind: "target";
      readonly changes: readonly {
        readonly edits: string;
        readonly quote: string;
      }[];
    }
);

export type DiscardAnswer = "discard" | "connect" | "keep";

export type AskToDiscard = (
  question: DiscardQuestion,
) => Effect.Effect<DiscardAnswer>;

export interface DiscardContent {
  readonly lines: readonly string[];
  readonly changes: Extract<DiscardQuestion, { kind: "target" }>["changes"];
}

export interface DiscardConfirmation extends Omit<ConfirmOptions, "content"> {
  readonly content: DiscardContent;
}

export type ConfirmDiscard = (
  confirmation: DiscardConfirmation,
) => Effect.Effect<boolean>;

export const askToDiscard =
  (confirm: ConfirmDiscard): AskToDiscard =>
  (question) =>
    Effect.suspend(() => {
      let connects = false;
      const connectLabel =
        question.kind === "annotation" ? question.connectLabel : null;
      return confirm({
        title: question.title,
        content: contentOf(question),
        action: m.annot_view_conflict_discard(),
        destructive: true,
        beside: [
          ...copyHelp(question.words),
          ...(connectLabel === null
            ? []
            : [
                {
                  label: connectLabel,
                  run: () => {
                    connects = true;
                  },
                  closes: true as const,
                },
              ]),
        ],
      }).pipe(
        Effect.map((discards) =>
          discards ? "discard" : connects ? "connect" : "keep",
        ),
      );
    });

const contentOf = (question: DiscardQuestion): DiscardContent =>
  question.kind === "annotation"
    ? { lines: [question.name, question.reason], changes: [] }
    : {
        lines: [m.modal_unsent_discard_content()],
        changes: question.changes,
      };

export const confirmDiscardIn =
  (app: App): ConfirmDiscard =>
  ({ content, ...options }) =>
    Effect.suspend(() =>
      awaitConfirm({ ...options, content: drawContent(content) }, app),
    );

function drawContent({ lines, changes }: DiscardContent): DocumentFragment {
  const content = createFragment();
  for (const text of lines) content.createEl("p", { text });
  if (changes.length === 0) return content;
  const names = content.createEl("ul");
  for (const { edits, quote } of changes) {
    const line = names.createEl("li", { text: edits });
    line.createDiv({ cls: cn("zt:text-muted-foreground"), text: quote });
  }
  return content;
}
