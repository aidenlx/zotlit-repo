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

const QUESTION: DiscardQuestion = {
  kind: "annotation",
  title: "Not in Zotero",
  name: "worth quoting",
  reason: "The PDF is gone",
  words: [{ text: null, comment: "worth quoting", tags: [] }],
  connectLabel: "Connect again",
};

type Press = "discard" | "connect" | "cancel";

export type DiscardAnswers = Readonly<Record<Press, DiscardAnswer>>;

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
  const answer = (press: Press) => {
    pressWhenOpen(press);
    return Effect.runPromise(ask(QUESTION));
  };
  return {
    discard: await answer("discard"),
    connect: await answer("connect"),
    cancel: await answer("cancel"),
  };
}
