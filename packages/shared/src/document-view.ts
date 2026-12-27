import type { Effect } from "effect";

import type { DurableAnchor, PageQualityStatus, PdfLocator } from "./anchor.ts";

export interface LogicalBlock {
  readonly text: string;
  /** Finds the start of the text. An empty `exact` means the whole page. */
  readonly anchor: DurableAnchor<PdfLocator>;
  /** The rest of a paragraph that starts on an earlier page. */
  readonly continuesEarlierPage?: true;
}

export interface LogicalPage {
  readonly quality: PageQualityStatus;
  /** The page has the rest of a paragraph that a block of an earlier page gives whole, so `blocks` can be empty. */
  readonly continuesEarlierBlock?: true;
  /** The paragraphs that start on the page, each one whole, and maybe the rest of one that starts on an earlier page. Without running heads and page numbers. */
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
