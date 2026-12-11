import { Redacted } from "effect";

export function fillPasswordField(
  input: HTMLInputElement,
  password: Redacted.Redacted<string> | undefined,
): void {
  input.type = password ? "text" : "password";
  input.value = password ? Redacted.value(password) : "";
}

export function copyPassword(password: Redacted.Redacted<string>): void {
  Zotero.Utilities.Internal.copyTextToClipboard(Redacted.value(password));
}
