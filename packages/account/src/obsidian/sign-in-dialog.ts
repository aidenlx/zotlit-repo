import type { SignInView } from "#core/sign-in-model.ts";
import type { App } from "obsidian";
import { ButtonComponent, Modal, Setting } from "obsidian";

import {
  dialogFooter,
  footerButton,
  frameDialog,
} from "@zotlit/obsidian-kit/dialog-frame.ts";
import { cn } from "@zotlit/obsidian-kit/utils.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

export interface SignInDialogActions {
  readonly signIn: () => void;
  readonly useCode: () => void;
  readonly cancel: () => void;
  readonly openCodePage: () => void;
  readonly copy: (win: Window, text: string, copied: string) => void;
}

export class SignInDialog extends Modal {
  readonly #actions: SignInDialogActions;

  constructor(app: App, actions: SignInDialogActions) {
    super(app);
    this.#actions = actions;
    frameDialog(this);
    this.contentEl.addClasses([
      cn("zt:flex"),
      cn("zt:flex-col"),
      cn("zt:gap-3"),
    ]);
    this.modalEl.setAttr("data-zotlit-sign-in", "");
    this.setTitle(m.account_sign_in_title());
  }

  draw(view: SignInView): void {
    const { contentEl } = this;
    contentEl.empty();
    this.modalEl.setAttr("data-state", view.kind);
    const footer = dialogFooter(this);
    switch (view.kind) {
      case "start": {
        contentEl.createEl("p", { text: m.settings_account_sign_in_desc() });
        footerButton(footer, m.account_sign_in_use_code_action(), () =>
          this.#actions.useCode(),
        );
        footerButton(footer, m.settings_account_sign_in_action(), () =>
          this.#actions.signIn(),
        ).setCta();
        return;
      }
      case "waiting": {
        contentEl.createEl("p", { text: m.account_sign_in_waiting() });
        new Setting(contentEl)
          .setName(m.account_sign_in_use_code_name())
          .setDesc(m.account_sign_in_use_code_desc())
          .addButton((button) =>
            button
              .setButtonText(m.account_sign_in_use_code_action())
              .onClick(() => this.#actions.useCode()),
          );
        footerButton(footer, m.account_sign_in_cancel_action(), () =>
          this.#actions.cancel(),
        );
        return;
      }
      case "getting": {
        contentEl.createEl("p", { text: m.account_sign_in_code_getting() });
        footerButton(footer, m.account_sign_in_cancel_action(), () =>
          this.#actions.cancel(),
        );
        return;
      }
      case "refused": {
        contentEl.createEl("p", { cls: "mod-warning", text: view.text });
        footerButton(footer, m.account_sign_in_cancel_action(), () =>
          this.#actions.cancel(),
        );
        footerButton(footer, m.account_sign_in_try_again_action(), () =>
          this.#actions.useCode(),
        )
          .setCta()
          .setDisabled(view.tryAgain === "off");
        return;
      }
      case "code": {
        contentEl.createEl("p", {
          text: m.account_sign_in_code_desc({ address: view.address }),
        });
        contentEl.createDiv({
          cls: cn(
            "zt:my-2 zt:text-center zt:font-mono zt:text-2xl zt:tracking-widest zt:select-text zt:text-foreground",
          ),
          attr: { "data-sign-in-code": "" },
          text: view.code,
        });
        const bar = contentEl.createDiv({
          cls: cn("zt:flex zt:flex-wrap zt:justify-center zt:gap-2"),
        });
        new ButtonComponent(bar)
          .setButtonText(m.account_sign_in_code_open_action())
          .setCta()
          .onClick(() => this.#actions.openCodePage());
        new ButtonComponent(bar)
          .setButtonText(m.account_sign_in_code_copy_action())
          .onClick(() =>
            this.#actions.copy(
              this.modalEl.win,
              view.code,
              m.account_sign_in_code_copied(),
            ),
          );
        new ButtonComponent(bar)
          .setButtonText(m.account_sign_in_code_copy_link_action())
          .onClick(() =>
            this.#actions.copy(
              this.modalEl.win,
              view.link,
              m.account_sign_in_code_link_copied(),
            ),
          );
        contentEl.createEl("p", { text: m.account_sign_in_code_wait() });
        footerButton(footer, m.account_sign_in_cancel_action(), () =>
          this.#actions.cancel(),
        );
        return;
      }
      case "done":
        return;
    }
  }
}
