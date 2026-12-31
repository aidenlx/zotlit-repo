import { Effect } from "effect";
import type { App } from "obsidian";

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

export const askToDiscard =
  (app: App): AskToDiscard =>
  (question) =>
    Effect.suspend(() => {
      let connects = false;
      const connectLabel =
        question.kind === "annotation" ? question.connectLabel : null;
      return awaitConfirm(
        {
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
        },
        app,
      ).pipe(
        Effect.map((discards) =>
          discards ? "discard" : connects ? "connect" : "keep",
        ),
      );
    });

function contentOf(question: DiscardQuestion): DocumentFragment {
  const content = createFragment();
  if (question.kind === "annotation") {
    content.createEl("p", { text: question.name });
    content.createEl("p", { text: question.reason });
    return content;
  }
  content.createEl("p", { text: m.modal_unsent_discard_content() });
  const names = content.createEl("ul");
  for (const { edits, quote } of question.changes) {
    const line = names.createEl("li", { text: edits });
    line.createDiv({ cls: cn("zt:text-muted-foreground"), text: quote });
  }
  return content;
}
