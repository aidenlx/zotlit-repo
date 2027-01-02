import type { App } from "obsidian";
import { Modal, TextComponent } from "obsidian";

import {
  dialogFooter,
  field,
  footerButton,
  frameDialog,
  note,
} from "@zotlit/obsidian-kit/dialog-frame.ts";
import { cn } from "@zotlit/obsidian-kit/utils.ts";
import { isUserStop } from "@zotlit/plugin-kernel/user-cancel.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { profileDraftStatus } from "./draft-presentation.ts";
import type {
  LiteratureNoteProfile,
  PreparedProfileCreation,
  ProfileCreateOptions,
} from "./service.ts";

export interface ProfileDestinationDeps {
  app: App;
  defaultFolder: string;
  prepareCreate(
    options: ProfileCreateOptions,
  ): Promise<PreparedProfileCreation>;
}

export class ProfileDestinationModal extends Modal {
  readonly #deps;
  readonly #decision = Promise.withResolvers<
    LiteratureNoteProfile | undefined
  >();
  readonly result = this.#decision.promise;
  #revision = 0;
  #closed = false;
  #saving = false;

  constructor(deps: ProfileDestinationDeps) {
    super(deps.app);
    this.#deps = deps;
  }

  override onOpen(): void {
    frameDialog(this);
    this.setTitle(m.settings_profile_add());
    note(this.contentEl, { text: m.settings_profile_destination_desc() });
    const controls = this.contentEl.createDiv({
      cls: cn("zt:flex zt:flex-col zt:gap-4"),
    });
    const name = new TextComponent(
      field(controls, m.settings_profile_name_name()),
    );
    const folder = new TextComponent(
      field(controls, m.settings_profile_folder_name()),
    ).setPlaceholder(
      m.settings_profile_same_as_default({
        value: this.#deps.defaultFolder || "/",
      }),
    );
    const reason = note(controls, { status: true });
    let draft: PreparedProfileCreation | undefined;
    let nameEdited = false;
    const footer = dialogFooter(this);
    const create = footerButton(footer, m.settings_profile_add(), async () => {
      if (!draft || draft.constraint || this.#saving) return;
      create.setDisabled(true);
      name.setDisabled(true);
      folder.setDisabled(true);
      cancel.setDisabled(true);
      const error = await this.save(draft);
      if (error === undefined) return;
      reason.set(error, "error");
      create.setDisabled(false);
      name.setDisabled(false);
      folder.setDisabled(false);
      cancel.setDisabled(false);
    })
      .setCta()
      .setDisabled(true);
    const cancel = footerButton(footer, m.modal_cancel(), () => this.close());
    const update = async () => {
      if (this.#saving) return;
      const revision = ++this.#revision;
      draft = undefined;
      create.setDisabled(true);
      try {
        const prepared = await this.#deps.prepareCreate({
          label: name.getValue(),
          look: "default",
          bindings: { folder: folder.getValue() || undefined },
        });
        if (this.#closed || revision !== this.#revision) return;
        draft = prepared;
        const status = profileDraftStatus(prepared.constraint, {
          nameEdited,
          saving: this.#saving,
        });
        reason.set(status.message, status.tone);
        create.setDisabled(status.disabled);
      } catch (error) {
        if (this.#closed || revision !== this.#revision) return;
        reason.set(
          Error.isError(error)
            ? error.message
            : m.notice_profile_action_failed(),
          "error",
        );
      }
    };
    name.onChange(() => {
      nameEdited = true;
      void update();
    });
    folder.onChange(() => void update());
    name.inputEl.focus();
    void update();
  }

  async save(
    draft: Pick<PreparedProfileCreation, "create">,
  ): Promise<string | undefined> {
    this.#saving = true;
    try {
      const profile = await draft.create();
      this.#saving = false;
      this.#decision.resolve(profile);
      this.close();
      return undefined;
    } catch (error) {
      if (isUserStop(error)) return undefined;
      this.#saving = false;
      return Error.isError(error)
        ? error.message
        : m.notice_profile_action_failed();
    }
  }

  override close(): void {
    if (!this.#saving) super.close();
  }

  teardown(): void {
    super.close();
  }

  override onClose(): void {
    this.#closed = true;
    this.#decision.resolve(undefined);
    this.contentEl.empty();
  }
}
