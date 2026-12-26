import type {
  PackBinaryRefusal,
  PackBinaryStatus,
} from "@zotlit/resource-pack/status.ts";

export type PackEntryFailure =
  | { readonly state: "absent" }
  | {
      readonly state: "refused";
      readonly reason: Exclude<PackBinaryRefusal, { kind: "pack-absent" }>;
    }
  | {
      readonly state: "start-failed";
      readonly sha256: string;
      readonly detail: string;
      readonly restartable?: true;
    };

export type PackEntryOutcome =
  | PackEntryFailure
  | {
      readonly state: "ready";
      readonly version: string;
      readonly sha256: string;
    };

type StartOutcome = Extract<PackEntryOutcome, { readonly sha256: string }>;

export type PackEntryState =
  | { readonly state: "unread" }
  | { readonly state: "reading"; readonly previous: PackEntryOutcome | null }
  | PackEntryOutcome
  | { readonly state: "closed" };

export function isUnread(now: PackEntryState): boolean {
  return now.state === "unread";
}

export function isOutcome(now: PackEntryState): now is PackEntryOutcome {
  return outcomeOf(now) === now;
}

export function outcomeOf(now: PackEntryState): PackEntryOutcome | null {
  switch (now.state) {
    case "unread":
    case "closed":
      return null;
    case "reading":
      return now.previous;
    default:
      return now;
  }
}

export function failureStatus(failure: PackEntryFailure): PackBinaryRefusal {
  switch (failure.state) {
    case "absent":
      return { kind: "pack-absent" };
    case "refused":
      return failure.reason;
    case "start-failed":
      return {
        kind: "failed",
        detail: failure.detail,
        ...(failure.restartable && { restartable: true }),
      };
  }
}

export function packEntryStatus(now: PackEntryState): PackBinaryStatus | null {
  const outcome = outcomeOf(now);
  if (outcome === null) return null;
  return outcome.state === "ready"
    ? { kind: "ready", version: outcome.version }
    : failureStatus(outcome);
}

export function sameStatus(a: PackBinaryStatus, b: PackBinaryStatus): boolean {
  if (a.kind === "ready" && b.kind === "ready") return a.version === b.version;
  if (a.kind === "failed" && b.kind === "failed") return a.detail === b.detail;
  return a.kind === b.kind;
}

export function located(
  now: PackEntryState,
  installed: boolean,
): PackEntryState {
  if (now.state === "closed") return now;
  const last = outcomeOf(now);
  if (installed === (last?.state !== "absent")) return now;
  const outcome = installed ? null : ({ state: "absent" } as const);
  return now.state === "reading"
    ? { state: "reading", previous: outcome }
    : (outcome ?? { state: "unread" });
}

export function readSettled(
  now: PackEntryState,
  outcome: PackEntryOutcome,
): PackEntryState {
  const last = outcomeOf(now);
  return outcome.state === "ready" &&
    last?.state === "start-failed" &&
    last.restartable &&
    last.sha256 === outcome.sha256
    ? last
    : outcome;
}

export function startSettled(
  now: PackEntryState,
  outcome: StartOutcome,
): PackEntryState {
  const last = outcomeOf(now);
  if (!last || !("sha256" in last) || last.sha256 !== outcome.sha256)
    return now;
  return now.state === "reading" ? { ...now, previous: outcome } : outcome;
}
