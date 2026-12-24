import { ButtonComponent, ConfirmationModal } from "obsidian";
import { vi } from "vitest";

/** `beside`: the button before the last one. */
export function answerConfirmation(confirmed: boolean | "beside") {
  const clicked = vi.spyOn(ButtonComponent.prototype, "onClick");
  const opened = vi
    .spyOn(ConfirmationModal.prototype, "open")
    .mockImplementation(function (this: ConfirmationModal) {
      if (confirmed === false) return this.close();
      const press = clicked.mock.calls.at(confirmed === "beside" ? -2 : -1)![0];
      const staysOpen = press(new MouseEvent("click"));
      if (!staysOpen) this.close();
    });
  return {
    opened,
    [Symbol.dispose]() {
      opened.mockRestore();
      clicked.mockRestore();
    },
  };
}
