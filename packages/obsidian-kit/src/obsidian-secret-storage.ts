import { Option, Redacted } from "effect";
import type { SecretStorage } from "obsidian";

/** Obsidian's typed `SecretStorage` has no delete, so ZotLit clears a secret with an empty text. */
export function readSecret(
  secrets: Pick<SecretStorage, "getSecret">,
  id: string,
  { trim = false }: { readonly trim?: boolean } = {},
): Option.Option<Redacted.Redacted<string>> {
  const stored = Redacted.value(Redacted.make(secrets.getSecret(id)));
  const secret = trim ? stored?.trim() : stored;
  return secret ? Option.some(Redacted.make(secret)) : Option.none();
}

/** True also for a secret with an empty text. */
export function holdsSecret(
  secrets: Pick<SecretStorage, "getSecret">,
  id: string,
): boolean {
  return Redacted.value(Redacted.make(secrets.getSecret(id))) !== null;
}

export function writeSecret(
  secrets: Pick<SecretStorage, "setSecret">,
  id: string,
  secret: Redacted.Redacted<string>,
): void {
  secrets.setSecret(id, Redacted.value(secret));
}
