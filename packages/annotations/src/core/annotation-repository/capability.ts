import type { AccessRefusal } from "#core/unsent-annotation/delivery.ts";
import type { DateTime } from "effect";

export type MissingPermission = Exclude<
  AccessRefusal["kind"],
  "library-read-only"
>;

export type EditingCapability =
  | { kind: "writable"; missing?: MissingPermission }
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
