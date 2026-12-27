import type { Effect } from "effect";

import type { DurableAnchor, PageQualityStatus, PdfLocator } from "./anchor.ts";

export interface LogicalBlock {
  readonly text: string;
  /** Finds the start of the text. An empty `exact` means the whole page. */
  readonly anchor: DurableAnchor<PdfLocator>;
}

export interface LogicalPage {
  readonly quality: PageQualityStatus;
  /** The paragraphs that start on the page, without running heads and page numbers. One that goes on at the next page is whole here, and is not a block of that page. The first page of an answer also has the rest of the paragraph that starts before it. */
  readonly blocks: readonly LogicalBlock[];
}

export interface OutlineNode {
  readonly title: string;
  /** From 1. */
  readonly level: number;
  readonly target: PdfLocator;
}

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
