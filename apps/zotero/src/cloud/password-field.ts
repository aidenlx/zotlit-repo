import { Redacted } from "effect";

// The two places where the pane hands the WebDAV password to the researcher:
// the password field and the clipboard.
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
