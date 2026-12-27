import type { DateTime } from "effect";

export type EditingCapability =
  | { kind: "writable" }
  | { kind: "authorization-required" }
  | { kind: "authorizing"; awaiting: "zotero" | "obsidian" }
  | { kind: "cooldown"; retryAfter: DateTime.Utc }
  | {
      kind: "read-only";
      reason:
        | "zotero-unavailable"
        | "local-api-disabled"
        | "incompatible-zotero"
        | "invalid-response"
        | "server-changed"
        | "library-read-only"
        | "group-read-only"
        | "probing";
    };
