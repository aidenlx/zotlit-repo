import { vi } from "vitest";

import { Modal } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";

import { NewPartialModal } from "#obsidian/view/new-partial.ts";

export function openedPartialPrompt() {
  const { promise, resolve } = Promise.withResolvers<
    NewPartialModal & Modal
  >();
  const open = Reflect.get<Modal, "open">(Modal.prototype, "open");
  const spy = vi.spyOn(Modal.prototype, "open").mockImplementation(function (
    this: Modal,
  ) {
    open.call(this);
    if (this instanceof NewPartialModal) resolve(this);
  });
  return { opened: promise, [Symbol.dispose]: () => spy.mockRestore() };
}
