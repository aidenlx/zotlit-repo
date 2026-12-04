import type { Modal } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import {
  ButtonComponent,
  TextComponent,
  controlsOf,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

export function partialNameField(modal: Modal): TextComponent {
  return [...modal.contentEl.querySelectorAll<HTMLElement>("label")]
    .flatMap((label) => controlsOf(label.lastElementChild as HTMLElement))
    .find((control) => control instanceof TextComponent)!;
}

export function partialPromptButton(
  modal: Modal,
  text: string,
): ButtonComponent {
  return controlsOf(
    modal.modalEl.querySelector<HTMLElement>(".modal-button-container")!,
  ).find(
    (control) => control instanceof ButtonComponent && control.text === text,
  ) as ButtonComponent;
}

export function answerPartialPrompt(modal: Modal, name: string | null): void {
  modal.onOpen();
  if (name !== null) {
    partialNameField(modal).type(name);
    partialPromptButton(modal, m.partial_new_action()).click();
  }
  modal.onClose();
}
