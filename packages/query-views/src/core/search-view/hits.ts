import { markupToPlainText } from "@zotlit/db/annotation-markup";
import { annotationColorLabel } from "@zotlit/plugin-kernel/annotation-colors.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { passageLabel } from "@zotlit/shared/passage-label";

import type { Hit, Marked, Paper } from "./model.ts";
import { pageText } from "./presentation.ts";

type AnnotationHit = Extract<Hit, { kind: "annotation" }>;

type PageOfHit = Pick<
  Extract<Hit, { kind: "page" }>,
  "pageIndex" | "pageLabel"
>;

const pagePlace = ({ pageIndex }: Pick<PageOfHit, "pageIndex">) =>
  m.search_view_hit_page_place({ page: pageIndex + 1 });

export const pageLabelText = (place: PageOfHit) =>
  place.pageLabel === null ? pagePlace(place) : pageText(place.pageLabel);

/** What a screen reader hears before the text of a hit: its kind, the name of its color and its page. */
export function hitName(hit: Hit): string {
  const onPage = (kind: string, pageLabel: string | null) =>
    pageLabel === null
      ? kind
      : m.search_view_hit_name({ kind, page: pageText(pageLabel) });
  switch (hit.kind) {
    case "annotation":
      return onPage(
        hit.color === null
          ? m.search_view_hit_annotation()
          : m.search_view_hit_color({ color: annotationColorLabel(hit.color) }),
        hit.pageLabel,
      );
    case "page":
      return hit.pageLabel === null
        ? pagePlace(hit)
        : onPage(m.search_view_hit_page(), hit.pageLabel);
    case "abstract":
      return m.search_view_hit_abstract();
    case "match":
      return m.search_view_hit_match();
  }
}

/** The label at the end of the first line of a hit. */
export function hitLabel(hit: Hit): string | null {
  switch (hit.kind) {
    case "annotation":
      return hit.pageLabel === null ? null : pageText(hit.pageLabel);
    case "page":
      return hit.text === null ? null : pageLabelText(hit);
    case "abstract":
      return m.search_view_hit_abstract();
    case "match":
      return m.search_view_hit_match();
  }
}

/** The text of the link of a hit in a note. */
export function hitLinkLabel(paper: Pick<Paper, "title">, hit: Hit): string {
  switch (hit.kind) {
    case "annotation":
      return (
        passageLabel(
          hit.pageLabel && pageText(hit.pageLabel),
          markupToPlainText(hit.text.text || hit.comment.text),
        ) || m.search_view_hit_annotation()
      );
    case "page": {
      const { text = "", ranges = [] } = hit.text ?? {};
      return passageLabel(pageLabelText(hit), text.slice(ranges[0]?.[0] ?? 0));
    }
    case "abstract":
    case "match":
      return passageLabel(null, markupToPlainText(paper.title.text));
  }
}

interface AnnotationLines {
  readonly first: Marked;
  readonly firstIsComment: boolean;
  readonly comment: Marked | null;
}

/** An annotation shows its text with its comment below; one with no text shows its comment as its first line. */
export function annotationLines(hit: AnnotationHit): AnnotationLines {
  if (hit.text.text.trim() === "")
    return { first: hit.comment, firstIsComment: true, comment: null };
  return {
    first: hit.text,
    firstIsComment: false,
    comment: hit.comment.text.trim() === "" ? null : hit.comment,
  };
}

export function emptyAnnotationLabel({ type, text, comment }: AnnotationHit) {
  if (`${text.text}${comment.text}`.trim() !== "") return null;
  switch (type) {
    case "image":
      return m.library_view_card_annotation_image();
    case "ink":
      return m.library_view_card_annotation_ink();
    default:
      return m.search_view_hit_annotation();
  }
}

/** The accessible name of the count of a paper, which collapses its hits. */
export const matchesName = (paper: Paper, lowerBound: boolean) =>
  lowerBound
    ? m.search_view_paper_matches_at_least({ count: paper.matchCount })
    : m.search_view_paper_matches({ count: paper.matchCount });
