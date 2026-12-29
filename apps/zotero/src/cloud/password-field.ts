import { Effect, Redacted } from "effect";

import { Clipboard } from "#kit/clipboard.ts";

export function fillPasswordField(
  input: HTMLInputElement,
  password: Redacted.Redacted<string> | undefined,
): void {
  input.type = password ? "text" : "password";
  input.value = password ? Redacted.value(password) : "";
}

export const copyPassword = Effect.fnUntraced(function* (
  password: Redacted.Redacted<string>,
) {
  const clipboard = yield* Clipboard;
  yield* clipboard.copy(Redacted.value(password));
});
