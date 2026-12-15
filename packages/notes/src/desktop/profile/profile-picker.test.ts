import type { ProfilePreview } from "#desktop/note-feature/index.ts";
import type { App } from "obsidian";
// @vitest-environment happy-dom
import { SuggestModal } from "obsidian";
import { expect, it, onTestFinished, vi } from "vitest";

import {
  keymapApp,
  pressTop,
} from "@zotlit/obsidian-kit/__fixtures__/keymap.ts";
import { modalAnswer } from "@zotlit/obsidian-kit/modal-answer.ts";
import type { ProfileId } from "@zotlit/obsidian-kit/profile-stamp.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import type {
  LiteratureNoteProfileChoice,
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
const emptyApp = stubService<App>("App", {
  keymap: stubService<App["keymap"]>("Keymap", {
    pushScope: vi.fn(),
    popScope: vi.fn(),
  }),
});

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
  const modal = opened.mock
    .instances[0] as SuggestModal<LiteratureNoteProfileChoice>;
  const rows = await modal.getSuggestions("");
  expect(rows).toMatchObject([
    { id: books.id },
    { id: "default" },
    { action: "new", label: m.modal_profile_new() },
  ]);
  modal.onClose();
  modal.onChooseSuggestion(rows[0]!, {} as KeyboardEvent);
  await expect(choice).resolves.toMatchObject({ id: books.id });
});

it("keeps Default first without preselection and resolves dismissal without a choice", async () => {
  using opened = vi.spyOn(SuggestModal.prototype, "open");
  const choice = choose(emptyApp, { previews: defaultAndBooks });
  const modal = opened.mock
    .instances[0] as SuggestModal<LiteratureNoteProfileChoice>;
  const rows = await modal.getSuggestions("");
  expect(rows).toMatchObject([
    { id: "default" },
    { id: books.id },
    { action: "new", label: m.modal_profile_new() },
  ]);
  modal.onClose();
  await expect(choice).resolves.toBeUndefined();
});

it("answers New profile when it is chosen after native close", async () => {
  using opened = vi.spyOn(SuggestModal.prototype, "open");
  const choice = choose(emptyApp, { previews: defaultAndBooks });
  const modal = opened.mock
    .instances[0] as SuggestModal<LiteratureNoteProfileChoice>;
  const rows = await modal.getSuggestions("");
  modal.onClose();
  modal.onChooseSuggestion(rows.at(-1)!, {} as KeyboardEvent);
  await expect(choice).resolves.toEqual({ action: "new" });
});

it("finds a Profile by its name without accents", async () => {
  using opened = vi.spyOn(SuggestModal.prototype, "open");
  void choose(emptyApp, {
    previews: [
      defaultAndBooks[0]!,
      { ...defaultAndBooks[1]!, label: "Études Łódź" },
    ],
  });
  const modal = opened.mock
    .instances[0] as SuggestModal<LiteratureNoteProfileChoice>;
  const rows = await modal.getSuggestions("etudes lodz");
  modal.onClose();
  expect(rows).toMatchObject([
    { id: books.id },
    { action: "new", label: m.modal_profile_new() },
  ]);
});

it("answers Import from the secondary action without choosing a Profile or New profile", async () => {
  using opened = vi.spyOn(SuggestModal.prototype, "open");
  const choice = choose(emptyApp, { previews: defaultAndBooks });
  const modal = opened.mock
    .instances[0] as SuggestModal<LiteratureNoteProfileChoice>;
  const rows = await modal.getSuggestions("");
  const el = document.createElement("div");
  modal.renderSuggestion(rows.at(-1)!, el);
  el.querySelector("button")!.click();
  await expect(choice).resolves.toEqual({ action: "import" });
});

it("imports from Enter on the focused secondary action, before the list takes the highlighted row", async () => {
  using opened = vi.spyOn(SuggestModal.prototype, "open");
  const app = keymapApp();
  const choice = choose(stubService<App>("App", app), {
    previews: defaultAndBooks,
  });
  const modal = opened.mock
    .instances[0] as SuggestModal<LiteratureNoteProfileChoice>;
  const rows = await modal.getSuggestions("");
  const el = document.body.createDiv();
  onTestFinished(() => el.remove());
  const draw = () => {
    el.empty();
    modal.renderSuggestion(rows.at(-1)!, el);
    return el.querySelector("button")!;
  };

  draw().focus();
  const button = draw();
  expect(app.scopes).toEqual([]);

  button.focus();
  expect(app.scopes).toHaveLength(1);
  expect(app.scopes[0]).not.toBe(modal.scope);
  expect(pressTop(app, { key: "Enter" }, button).defaultPrevented).toBe(true);

  await expect(choice).resolves.toEqual({ action: "import" });
  expect(app.scopes).toEqual([]);
});
