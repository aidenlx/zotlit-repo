import { Option, Redacted } from "effect";
import type { Headers } from "effect/http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { SecretStorage } from "obsidian";

import {
  readSecret,
  writeSecret,
} from "@zotlit/obsidian-kit/obsidian-secret-storage.ts";

const TOKEN_SECRET = "zotlit-mcp-token";

export function renewToken(storage: SecretStorage): Redacted.Redacted<string> {
  const token = Redacted.make(randomBytes(32).toString("hex"));
  writeSecret(storage, TOKEN_SECRET, token);
  return token;
}

export function accessToken(storage: SecretStorage): Redacted.Redacted<string> {
  return Option.getOrElse(readSecret(storage, TOKEN_SECRET), () =>
    renewToken(storage),
  );
}

export async function copyToken(
  storage: SecretStorage,
  clipboard: Clipboard,
): Promise<void> {
  await clipboard.writeText(Redacted.value(accessToken(storage)));
}

export function authorized(
  headers: Headers.Headers,
  token: Redacted.Redacted<string>,
): boolean {
  const expected = Buffer.from(`Bearer ${Redacted.value(token)}`);
  const supplied = Buffer.from(headers["authorization"] ?? "");
  return (
    expected.length === supplied.length && timingSafeEqual(expected, supplied)
  );
}
