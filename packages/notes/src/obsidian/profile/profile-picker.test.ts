import type { ProfilePreview } from "#obsidian/note-feature/types.ts";
import type { App } from "obsidian";
import { SuggestModal } from "obsidian";
import { expect, it, vi } from "vitest";

import { modalAnswer } from "@zotlit/obsidian-kit/modal-answer.ts";
import type { ProfileId } from "@zotlit/obsidian-kit/profile-stamp.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import type {
  LiteratureNoteProfileModal,
  ProfilePick,
} from "./profile-picker.ts";
import { openLiteratureNoteProfile } from "./profile-picker.ts";

const books = { id: "Bk3Qn7XvT2Lp" as ProfileId };
const defaultAndBooks: ProfilePreview[] = [
  {
    selector: "default",
    label: undefined,
    folder: "Literature",
    citationStyle: null,
    document: undefined,
    path: "Literature/Paper.md",
  },
  {
    selector: books.id,
    label: "Books",
    folder: "Reading",
    citationStyle: null,
    document: "zotlit-profile.books.md",
    path: "Reading/Paper.md",
  },
];
const emptyApp = stubService<App>("App", {});

function choose(
  app: App,
  options: Parameters<typeof openLiteratureNoteProfile>[1],
): Promise<ProfilePick | undefined> {
  return modalAnswer((settle) =>
    openLiteratureNoteProfile(app, options, settle),
  );
}

it("keeps the preselected choice when Obsidian closes before choosing it", async () => {
  using opened = vi.spyOn(SuggestModal.prototype, "open");
  const choice = choose(emptyApp, {
    preselected: books.id,
    previews: defaultAndBooks,
  });
  const modal = opened.mock.instances[0] as LiteratureNoteProfileModal;
  const rows = modal.getSuggestions("");
  expect(rows).toMatchObject([
    { id: books.id },
    { id: "default" },
    { action: "new" },
  ]);
  modal.onClose();
  modal.onChooseSuggestion(rows[0]!);
  await expect(choice).resolves.toMatchObject({ id: books.id });
});

it("finds a Profile by its name without accents", () => {
  using opened = vi.spyOn(SuggestModal.prototype, "open");
  void choose(emptyApp, {
    previews: [
      defaultAndBooks[0]!,
      { ...defaultAndBooks[1]!, label: "Études Łódź" },
    ],
  });
  const modal = opened.mock.instances[0] as LiteratureNoteProfileModal;
  const rows = modal.getSuggestions("etudes lodz");
  modal.onClose();
  expect(rows).toMatchObject([{ id: books.id }, { action: "new" }]);
});
