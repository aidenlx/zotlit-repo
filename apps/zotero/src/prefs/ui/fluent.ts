import type { FluentMessage } from "#lib/l10n.ts";

/** Fluent replaces the content of the element with the message, so the element takes no children. */
export function fluent(message: FluentMessage) {
  return {
    "data-l10n-id": message.id,
    "data-l10n-args":
      "args" in message ? JSON.stringify(message.args) : undefined,
  };
}
