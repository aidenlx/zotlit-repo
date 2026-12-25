import type { Effect } from "effect";

import type { PdfLocator } from "./anchor.ts";

export interface OutlineNode {
  readonly title: string;
  /** From 1. */
  readonly level: number;
  readonly target: PdfLocator;
}

/** An outline that a host makes from the text of a document. */
export interface GeneratedOutlineProvider<Source> {
  /**
   * The same key gives the same outline, and `source` runs only when the
   * provider needs it. Null: the provider gave no outline. A failure of
   * `source` passes through.
   */
  readonly generate: <E>(
    key: string,
    source: Effect.Effect<Source, E>,
  ) => Effect.Effect<readonly OutlineNode[] | null, E>;
}
