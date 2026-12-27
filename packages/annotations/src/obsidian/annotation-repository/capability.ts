import type { EditingCapability } from "#core/annotation-repository/capability.ts";
import { DateTime } from "effect";

import type { EditAccess } from "@zotlit/plugin-services/core/library-source/access.ts";
import type {
  LocalApiFailure,
  LocalApiState,
  WriteAuthorizationState,
} from "@zotlit/plugin-services/obsidian/zotero-local-api/service.ts";

import { libraryWordOf } from "#core/unsent-annotation/delivery.ts";

export type { EditingCapability } from "#core/annotation-repository/capability.ts";

export function onlineCapabilityOf(
  editing: EditAccess,
  groupID: number | null,
): EditingCapability {
  const last = editing.kind === "blocked" ? editing.last : undefined;
  const rights: EditAccess = last ? { kind: "known", access: last } : editing;
  const word = libraryWordOf(rights, groupID);
  switch (word) {
    case "library-read-only":
      return { kind: "read-only", reason: "group-read-only" };
    case "no-write-access":
    case "group-lost":
    case "my-library-lost":
      return editing.kind === "known"
        ? { kind: "writable", missing: word }
        : { kind: "writable" };
    case "open":
    case "unknown":
    case "key-problem":
      return { kind: "writable" };
  }
}

export function editingOffered(capability: EditingCapability): boolean {
  return !(
    capability.kind === "read-only" && capability.reason === "group-read-only"
  );
}

export function capabilityReason(capability: EditingCapability): string {
  switch (capability.kind) {
    case "read-only":
      return `read-only:${capability.reason}`;
    case "authorizing":
      return `authorizing:${capability.awaiting}`;
    case "writable":
      return capability.missing ? `writable:${capability.missing}` : "writable";
    default:
      return capability.kind;
  }
}

export function sameDeadline(a: DateTime.Utc, b: DateTime.Utc): boolean {
  return DateTime.Equivalence(a, b);
}

export function editingCapabilityOf(
  state: LocalApiState,
  writes: WriteAuthorizationState,
  now: DateTime.Utc,
): EditingCapability {
  if (writes.libraryReadOnly) {
    return { kind: "read-only", reason: "library-read-only" };
  }
  if (writes.authorizing) {
    return {
      kind: "authorizing",
      awaiting: writes.confirming ? "obsidian" : "zotero",
    };
  }
  switch (state.kind) {
    case "available": {
      if (state.authorized) return { kind: "writable" };
      const cooldownUntil = writes.cooldownUntil;
      return cooldownUntil !== null &&
        DateTime.isGreaterThan(cooldownUntil, now)
        ? { kind: "cooldown", retryAfter: cooldownUntil }
        : { kind: "authorization-required" };
    }
    case "probing":
      return { kind: "read-only", reason: "probing" };
    default:
      return capabilityOfFailure(state.failure, now);
  }
}

export function capabilityOfFailure(
  failure: LocalApiFailure,
  now: DateTime.Utc,
): EditingCapability {
  switch (failure.kind) {
    case "unreachable":
    case "unknown-outcome":
      return { kind: "read-only", reason: "zotero-unavailable" };
    case "local-api-disabled":
      return { kind: "read-only", reason: "local-api-disabled" };
    case "incompatible-zotero":
      return { kind: "read-only", reason: "incompatible-zotero" };
    case "server-changed":
      return { kind: "read-only", reason: "server-changed" };
    case "library-read-only":
      return { kind: "read-only", reason: "library-read-only" };
    case "unauthorized":
    case "denied":
    case "not-confirmed":
    case "not-remembered":
    case "not-saved":
      return { kind: "authorization-required" };
    case "cooldown":
      return {
        kind: "cooldown",
        retryAfter: DateTime.addDuration(now, failure.retryAfter),
      };
    case "invalid-response":
    case "conflict":
    case "write-token-used":
    case "not-found":
      return { kind: "read-only", reason: "invalid-response" };
    default:
      failure satisfies never;
      return { kind: "read-only", reason: "invalid-response" };
  }
}
