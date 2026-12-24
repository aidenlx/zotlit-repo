import { DateTime } from "effect";

import type { EditAccess } from "@zotlit/plugin-services/obsidian/library-source/online-access.ts";
import type {
  LocalApiFailure,
  LocalApiState,
  WriteAuthorizationState,
} from "@zotlit/plugin-services/obsidian/zotero-local-api/service.ts";

export type EditingCapability =
  | { kind: "writable" }
  | { kind: "authorization-required"; online?: never; problem?: never }
  | { kind: "authorization-required"; online: true; problem?: string }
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

export function onlineCapabilityOf(
  editing: EditAccess,
  groupID: number | null,
): EditingCapability {
  if (editing.kind === "blocked")
    return {
      kind: "authorization-required",
      online: true,
      problem: editing.problem,
    };
  if (editing.kind === "unknown")
    return { kind: "read-only", reason: "probing" };
  const { library, groups } = editing.access;
  const given =
    groupID === null ? library?.access : (groups[groupID] ?? "group-read-only");
  switch (given) {
    case undefined:
      return { kind: "read-only", reason: "probing" };
    case "edit":
      return { kind: "writable" };
    case "no-permission":
      return { kind: "authorization-required", online: true };
    case "group-read-only":
      return { kind: "read-only", reason: "group-read-only" };
  }
}

export function asksOnline(capability: EditingCapability): boolean {
  return (
    capability.kind === "authorization-required" && capability.online === true
  );
}

export function lacksPermission(capability: EditingCapability): boolean {
  return asksOnline(capability) && !("problem" in capability);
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
