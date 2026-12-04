import type { ProfileNoteDraft } from "#desktop/note-feature/service.ts";
import type { PreparedProfileCreation } from "#obsidian/profile/service.ts";
import { Effect } from "effect";
import type { App } from "obsidian";
import { TFile } from "obsidian";
import { expect, it, vi } from "vitest";

// @vitest-environment happy-dom
import { ButtonComponent } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import type { ProfileId } from "@zotlit/obsidian-kit/profile-stamp.ts";
import { captureLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { AbortError } from "@zotlit/plugin-kernel/abort-error.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import type { ProfileCreationDeps } from "./create-profile-modal.ts";
import { CreateProfileModal } from "./create-profile-modal.ts";

import { returned } from "#__fixtures__/mock-results.ts";
import { profileReader } from "#__fixtures__/profile/reader.ts";
import { defaults } from "#__fixtures__/settings.ts";

const id = "Bk3Qn7XvT2Lp" as ProfileId;
function fixture() {
  const profile = profileReader({
    ...defaults,
    profiles: [
      {
        id,
        label: "Reading",
        bindings: { "note.literature-folder": "Reading" },
      },
    ],
  }).resolveProfile(id)!;
  const create = vi.fn(async () => ({
    id,
    label: "Reading",
    document: "zotlit-profile.reading.md",
    path: "templates/zotlit-profile.reading.md",
    bindings: {},
    match: { state: "absent" as const, summary: m.profile_match_absent() },
  }));
  const draft: PreparedProfileCreation = {
    profile,
    source: "prepared source",
    inherited: ["citationStyle", "look"],
    create,
  };
  const prepareCreate = vi.fn(async () => draft);
  const writes = { count: 0 };
  const preview: ProfileNoteDraft = {
    path: "Reading/Paper-7cx.md",
    properties: {
      "zotero-key": "ABCD2345",
      "zotlit-profile": "Reading (Bk3Qn7XvT2Lp)",
    },
    body: "# Paper\nDefault look marker.",
    create: Effect.sync(() => {
      writes.count += 1;
      return { outcome: "created" as const, file: new TFile() };
    }),
  };
  const reader = profileReader();
  const deps: ProfileCreationDeps = {
    app: stubService<App>("App", {}),
    base: reader.resolveProfile("default")!,
    profiles: reader.profiles,
    prepareCreate,
    previewNote: async () => preview,
  };
  return { deps, draft, create, prepareCreate, preview, writes };
}

it.each([false, true])(
  "keeps the prepared note handoff and confirms a settings creation without a next-note action (context=%s)",
  async (useForNote) => {
    using label = vi.spyOn(ButtonComponent.prototype, "setButtonText");
    using disabled = vi.spyOn(ButtonComponent.prototype, "setDisabled");
    const saveLabel = useForNote
      ? m.settings_profile_create_use()
      : m.settings_profile_add();
    const saveDisabled = () =>
      disabled.mock.calls.findLast((_, index) => {
        const button = disabled.mock.instances[index];
        return button instanceof ButtonComponent && button.text === saveLabel;
      })?.[0];
    const f = fixture();
    const modal = new CreateProfileModal(f.deps, { styles: [], useForNote });
    modal.contentEl = document.createElement("div");
    modal.onOpen();
    expect(f.prepareCreate).toHaveBeenCalledTimes(1);
    await f.prepareCreate.mock.results.at(-1)!.value;
    await vi.waitFor(() => expect(saveDisabled()).toBe(false));
    label.mock.instances
      .filter((button) => button instanceof ButtonComponent)
      .find((button) => button.text === saveLabel)!
      .click();
    await expect(modal.result).resolves.toMatchObject({
      profile: { id },
      preview: f.preview,
    });
    expect(f.create).toHaveBeenCalledOnce();
    expect(f.writes.count).toBe(0);
    expect(
      label.mock.instances
        .filter(
          (button): button is ButtonComponent =>
            button instanceof ButtonComponent && button.text !== saveLabel,
        )
        .map((button) => button.text),
    ).toEqual([m.modal_cancel()]);
  },
);

it("says nothing when the dialog's Scope stops the save", async () => {
  using label = vi.spyOn(ButtonComponent.prototype, "setButtonText");
  using disabled = vi.spyOn(ButtonComponent.prototype, "setDisabled");
  using logs = captureLogRecords();
  const saveDisabled = () =>
    disabled.mock.calls.findLast((_, index) => {
      const button = disabled.mock.instances[index];
      return (
        button instanceof ButtonComponent &&
        button.text === m.settings_profile_add()
      );
    })?.[0];
  const f = fixture();
  f.create.mockRejectedValueOnce(new AbortError());
  const modal = new CreateProfileModal(f.deps, { styles: [] });
  modal.contentEl = document.createElement("div");
  modal.onOpen();
  expect(f.prepareCreate).toHaveBeenCalledTimes(1);
  await f.prepareCreate.mock.results.at(-1)!.value;
  await vi.waitFor(() => expect(saveDisabled()).toBe(false));
  label.mock.instances
    .filter((button) => button instanceof ButtonComponent)
    .find((button) => button.text === m.settings_profile_add())!
    .click();
  expect(f.create).toHaveBeenCalledOnce();
  await returned(f.create.mock.results[0]).catch(() => {});
  expect(
    logs.records.filter(
      (record) =>
        record.level === "error" &&
        record.category.join(".") === "zotlit.obsidian.setting-tab.profiles",
    ),
  ).toEqual([]);
  expect(modal.contentEl.querySelector('[role="status"]')!.textContent).toBe(
    "",
  );
});
