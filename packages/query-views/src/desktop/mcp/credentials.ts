import { Option, Redacted } from "effect";
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { SecretStorage, Setting } from "obsidian";

import {
  readSecret,
  writeSecret,
} from "@zotlit/obsidian-kit/obsidian-secret-storage.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

// A settings edit must never be able to select another plugin's credential.
const reference = /^zotlit-mcp-[a-f0-9]{16}$/;
export function credential(storage: SecretStorage, id: string) {
  return reference.test(id)
    ? readSecret(storage, id)
    : Option.none<Redacted.Redacted<string>>();
}

export function rotate(storage: SecretStorage, previous: string) {
  const id = `zotlit-mcp-${randomBytes(8).toString("hex")}`;
  writeSecret(storage, id, Redacted.make(randomBytes(32).toString("hex")));
  if (reference.test(previous))
    writeSecret(storage, previous, Redacted.make(""));
  return { "mcp.secret-id": id };
}

export function authorized(
  headers: Readonly<Record<string, string>>,
  token: Redacted.Redacted<string>,
) {
  const expected = Buffer.from(`Bearer ${Redacted.value(token)}`);
  const supplied = Buffer.from(headers.authorization ?? "");
  return (
    expected.length === supplied.length && timingSafeEqual(expected, supplied)
  );
}

export function tokenControl(
  setting: Setting,
  token: Redacted.Redacted<string>,
) {
  setting
    .addText((text) => text.setValue(Redacted.value(token)).setDisabled(true))
    .addButton((button) =>
      button
        .setButtonText(m.settings_mcp_copy())
        .onClick(() => navigator.clipboard.writeText(Redacted.value(token))),
    );
}
