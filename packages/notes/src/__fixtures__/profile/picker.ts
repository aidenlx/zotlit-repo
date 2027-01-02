import type {
  LiteratureNoteProfileModal,
  ProfileDialogPick,
  ProfilePickerRow,
} from "#obsidian/profile/profile-picker.ts";
import { SuggestModal } from "obsidian";
import { afterEach, beforeEach, vi } from "vitest";

import type { ProfileSelector } from "@zotlit/obsidian-kit/profile-stamp.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

export type ProfilePickerAnswer =
  | { readonly id: ProfileSelector }
  | ProfileDialogPick
  | undefined;

function answerPicker(
  modal: LiteratureNoteProfileModal,
  rows: readonly ProfilePickerRow[],
  answer: ProfilePickerAnswer,
): void {
  if (answer === undefined) {
    modal.close();
    return;
  }
  const row = rows.find((candidate) =>
    "id" in answer
      ? "id" in candidate && candidate.id === answer.id
      : "action" in candidate,
  );
  if (!row) throw new Error("The Profile picker shows no such row");
  if ("action" in answer && answer.action === "import") {
    modal.chooseImport();
    return;
  }
  modal.selectSuggestion(row, stubService<KeyboardEvent>("KeyboardEvent", {}));
}

export function profilePicker() {
  const shown: (readonly ProfilePickerRow[])[] = [];
  let answer: { readonly pick: ProfilePickerAnswer } | undefined;
  let opened = Promise.withResolvers<void>();
  let stack = new DisposableStack();

  beforeEach(() => {
    shown.length = 0;
    answer = undefined;
    opened = Promise.withResolvers<void>();
    stack.use(
      vi
        .spyOn(SuggestModal.prototype, "open")
        .mockImplementation(function (this: LiteratureNoteProfileModal) {
          const given = answer;
          void Promise.resolve(this.getSuggestions("")).then((rows) => {
            shown.push(rows);
            opened.resolve();
            if (given) answerPicker(this, rows, given.pick);
          });
        }),
    );
  });
  afterEach(() => {
    stack.dispose();
    stack = new DisposableStack();
  });

  return {
    shown,
    opened: () => opened.promise,
    answers(pick: ProfilePickerAnswer): void {
      answer = { pick };
    },
  };
}
