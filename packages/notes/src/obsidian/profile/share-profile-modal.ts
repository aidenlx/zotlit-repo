import type { App, ButtonComponent, TextComponent } from "obsidian";
import { Modal, Setting } from "obsidian";

import {
  dialogFooter,
  footerButton,
  frameDialog,
  heading,
  note,
} from "@zotlit/obsidian-kit/dialog-frame.ts";
import { cn } from "@zotlit/obsidian-kit/utils.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import type { PreparedProfileShare } from "./service.ts";
import type { ShareDestination, ShareOutput } from "./share-draft.ts";
import { ProfileShareDraft } from "./share-draft.ts";

export class ShareProfileModal extends Modal {
  readonly #plan: PreparedProfileShare;
  readonly #draft: ProfileShareDraft;
  readonly #decision = Promise.withResolvers<void>();
  readonly result = this.#decision.promise;
  #reason: { set(text: string, tone?: "muted" | "error"): void } | undefined;
  #bump: ButtonComponent | undefined;
  readonly #outputs: ButtonComponent[] = [];
  #closed = false;

  constructor(app: App, plan: PreparedProfileShare, share: ShareOutput) {
    super(app);
    this.#plan = plan;
    this.#draft = new ProfileShareDraft(plan, share);
  }

  override onOpen(): void {
    frameDialog(this);
    this.setTitle(m.profile_share_title({ label: this.#plan.manifest.name }));
    let version: TextComponent;
    new Setting(this.contentEl)
      .setName(m.profile_share_version())
      .addText((text) => {
        version = text;
        text.inputEl.addClass(cn("zt:w-28"));
        text
          .setValue(this.#draft.fields.version)
          .onChange((version) => this.#edit({ version }));
      })
      .addButton((button) => {
        this.#bump = button;
        button.setButtonText(m.profile_share_bump()).onClick(() => {
          const next = this.#draft.nextVersion;
          if (!next) return;
          version.setValue(next);
          this.#edit({ version: next });
        });
      });
    new Setting(this.contentEl)
      .setName(m.profile_share_author())
      .addText((text) =>
        text
          .setValue(this.#draft.fields.author)
          .onChange((author) => this.#edit({ author })),
      );
    const description = new Setting(this.contentEl)
      .setName(m.profile_share_description())
      .addTextArea((text) => {
        text.inputEl.addClass(cn("zt:w-full"), cn("zt:resize-y"));
        text.inputEl.rows = 3;
        text
          .setValue(this.#draft.fields.description)
          .onChange((description) => this.#edit({ description }));
      });
    description.settingEl.addClasses([cn("zt:flex-col"), cn("zt:gap-2")]);
    description.controlEl.addClass(cn("zt:w-full"));
    this.#partialChecklist(this.contentEl);
    new Setting(this.contentEl)
      .setName(m.profile_share_folders())
      .setDesc(m.profile_share_folders_desc())
      .addToggle((toggle) =>
        toggle
          .setValue(this.#draft.fields.includeFolders)
          .onChange((includeFolders) => this.#edit({ includeFolders })),
      );
    new Setting(this.contentEl)
      .setName(m.profile_share_include_match())
      .addToggle((toggle) =>
        toggle
          .setValue(this.#draft.fields.includeMatch)
          .onChange((includeMatch) => this.#edit({ includeMatch })),
      );
    this.#reason = note(this.contentEl, { status: true });
    const footer = dialogFooter(this);
    this.#outputs.push(
      footerButton(footer, m.profile_share_copy(), () =>
        this.#output("clipboard"),
      ),
      footerButton(footer, m.profile_share_save(), () =>
        this.#output("file"),
      ).setCta(),
    );
    footerButton(footer, m.modal_cancel(), () => this.close());
    this.#refresh();
  }

  override onClose(): void {
    this.#closed = true;
    this.#decision.resolve();
    this.contentEl.empty();
  }

  #partialChecklist(parent: HTMLElement): void {
    heading(parent, m.profile_share_partials()).addClass(cn("zt:pt-3"));
    note(parent, {
      text:
        this.#plan.partials.length > 0
          ? m.profile_share_partials_desc()
          : m.profile_share_no_partials(),
    });
    if (this.#plan.missing.length > 0)
      note(parent, {
        text: m.profile_share_missing_partials({
          names: this.#plan.missing.join(", "),
        }),
      });
    for (const name of this.#plan.partials)
      new Setting(parent).setName(name).addToggle((toggle) =>
        toggle
          .setValue(this.#draft.includesPartial(name))
          .onChange((isIncluded) => {
            this.#draft.includePartial(name, isIncluded);
            this.#refresh();
          }),
      );
  }

  #edit(change: Parameters<ProfileShareDraft["edit"]>[0]): void {
    this.#draft.edit(change);
    this.#refresh();
  }

  #refresh(): void {
    const { bundle } = this.#draft;
    this.#reason?.set(
      bundle.state === "refused" ? bundle.message : "",
      bundle.state === "refused" ? "error" : "muted",
    );
    this.#bump?.setDisabled(this.#draft.nextVersion === null);
    for (const button of this.#outputs)
      button.setDisabled(!this.#draft.canSend);
  }

  async #output(destination: ShareDestination): Promise<void> {
    if (this.#closed) return;
    const sent = this.#draft.send(destination);
    this.#refresh();
    await sent;
    if (!this.#closed) this.#refresh();
  }
}
