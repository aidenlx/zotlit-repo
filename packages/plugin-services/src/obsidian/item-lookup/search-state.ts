import type { PackBinaryRefusal } from "@zotlit/resource-pack/status.ts";
import type {
  SearchComponentName,
  SearchIndexState,
} from "@zotlit/zotero-reads/contract/rpc.ts";
import { sameSearchIndexState } from "@zotlit/zotero-reads/contract/rpc.ts";

export type SearchComponentCause =
  | PackBinaryRefusal
  | { readonly kind: "unsupported-platform"; readonly platform: string };

export interface SearchComponentMissing {
  readonly component: SearchComponentName;
  readonly cause: SearchComponentCause;
}

export type SearchState =
  | Exclude<SearchIndexState, { readonly _tag: "ComponentMissing" }>
  | ({ readonly _tag: "ComponentMissing" } & SearchComponentMissing);

export const IDLE: SearchState = { _tag: "Idle" };

export function searchStateOf(
  missing: SearchComponentMissing | null,
  index: SearchIndexState,
): SearchState {
  if (missing !== null) return { _tag: "ComponentMissing", ...missing };
  return index._tag === "ComponentMissing" ? IDLE : index;
}

export function sameSearchState(a: SearchState, b: SearchState): boolean {
  if (a._tag === "ComponentMissing" || b._tag === "ComponentMissing")
    return (
      a._tag === "ComponentMissing" &&
      b._tag === "ComponentMissing" &&
      a.component === b.component &&
      sameCause(a.cause, b.cause)
    );
  return sameSearchIndexState(a, b);
}

function sameCause(a: SearchComponentCause, b: SearchComponentCause): boolean {
  if (a.kind === "failed" || b.kind === "failed")
    return a.kind === "failed" && b.kind === "failed" && a.detail === b.detail;
  if (a.kind === "unsupported-platform" || b.kind === "unsupported-platform")
    return (
      a.kind === "unsupported-platform" &&
      b.kind === "unsupported-platform" &&
      a.platform === b.platform
    );
  return a.kind === b.kind;
}

export function searchRerunKey(state: SearchState): string {
  switch (state._tag) {
    case "Ready":
      return `Ready:${state.updating}`;
    case "ComponentMissing":
      return `ComponentMissing:${state.cause.kind}`;
    default:
      return state._tag;
  }
}
