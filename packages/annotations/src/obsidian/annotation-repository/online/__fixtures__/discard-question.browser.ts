import type {
  DiscardAnswer,
  DiscardQuestion,
} from "#obsidian/annotation-repository/online/discard-question.ts";
import { Effect } from "effect";
import { ButtonComponent, ConfirmationModal } from "obsidian";

import { editorApp } from "@zotlit/obsidian-kit/__fixtures__/editor-app.ts";

import {
  askToDiscard,
  confirmDiscardIn,
} from "#obsidian/annotation-repository/online/discard-question.ts";

const ONE_ANNOTATION: DiscardQuestion = {
  kind: "annotation",
  title: "Not in Zotero",
  name: "worth quoting",
  reason: "The PDF is gone",
  words: [{ text: null, comment: "worth quoting", tags: [] }],
  connectLabel: "Connect again",
};

const ALL_CHANGES: DiscardQuestion = {
  kind: "target",
  title: "1 change",
  changes: [{ edits: "Comment: mine", quote: "this process" }],
  words: [],
};

type Press = "discard" | "connect" | "cancel";

export interface DiscardAnswers {
  readonly annotation: Readonly<Record<Press, DiscardAnswer>>;
  readonly target: Readonly<Record<Exclude<Press, "connect">, DiscardAnswer>>;
}

function pressWhenOpen(press: Press): void {
  const buttons: ((event: MouseEvent) => unknown)[] = [];
  ButtonComponent.prototype.onClick = function (run) {
    buttons.push(run);
    return this;
  };
  ConfirmationModal.prototype.open = function () {
    const run = {
      discard: buttons.at(-1),
      connect: buttons.at(-2),
      cancel: undefined,
    }[press];
    const staysOpen = run?.(new MouseEvent("click"));
    if (!staysOpen) this.close();
  };
}

export async function run(): Promise<DiscardAnswers> {
  const ask = askToDiscard(confirmDiscardIn(editorApp()));
  const answer = (question: DiscardQuestion, press: Press) => {
    pressWhenOpen(press);
    return Effect.runPromise(ask(question));
  };
  return {
    annotation: {
      discard: await answer(ONE_ANNOTATION, "discard"),
      connect: await answer(ONE_ANNOTATION, "connect"),
      cancel: await answer(ONE_ANNOTATION, "cancel"),
    },
    target: {
      discard: await answer(ALL_CHANGES, "discard"),
      cancel: await answer(ALL_CHANGES, "cancel"),
    },
  };
}
