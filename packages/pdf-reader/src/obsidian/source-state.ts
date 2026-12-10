import type { DocumentSource } from "#/core/index.ts";

/**
 * What a source view keeps in its view state: what names the source to its
 * owner. It holds no address, no token and no bytes.
 */
export interface SavedSource {
  readonly owner: string;
  readonly key: string;
  readonly name: string;
}

/** Why a read still failed after its one retry. The pages already drawn stay. */
export type ReadStall = "failed" | "gone" | "refused";

/**
 * What a source view shows. A restore goes from `waiting` (no resolver of the
 * owner yet) through `resolving` to `shown` or `refused`; a read that fails
 * with `changed` goes from `shown` to `resolving` again.
 */
export type SourcePhase =
  | { readonly kind: "waiting"; readonly saved: SavedSource }
  | { readonly kind: "resolving"; readonly saved: SavedSource }
  | {
      readonly kind: "refused";
      readonly saved: SavedSource;
      readonly message: string;
    }
  | {
      readonly kind: "shown";
      readonly source: DocumentSource;
      readonly stall: ReadStall | null;
    };
