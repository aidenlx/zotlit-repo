import { Option, Redacted } from "effect";
import type { SecretStorage } from "obsidian";

/**
 * Obsidian's secret storage has no delete, so a cleared secret stays as an empty
 * one. A missing and an empty secret both read as none.
 */
export function readSecret(
  secrets: Pick<SecretStorage, "getSecret">,
  id: string,
  { trim = false }: { readonly trim?: boolean } = {},
): Option.Option<Redacted.Redacted<string>> {
  const stored = Redacted.value(Redacted.make(secrets.getSecret(id)));
  const secret = trim ? stored?.trim() : stored;
  return secret ? Option.some(Redacted.make(secret)) : Option.none();
}
