import type { DbUnavailable } from "@zotlit/zotero-reads/contract/db-unavailable.ts";

export interface ConnectionState {
  readonly state: "loading" | "ready" | "degraded";
  readonly error: DbUnavailable | null;
  readonly moved: boolean;
}

export function unavailable(deps: { reads: ConnectionState }): boolean {
  return (
    deps.reads.state === "degraded" ||
    (deps.reads.error !== null && deps.reads.moved)
  );
}

export function refreshFailed(deps: { reads: ConnectionState }): boolean {
  return !unavailable(deps) && deps.reads.error !== null;
}
