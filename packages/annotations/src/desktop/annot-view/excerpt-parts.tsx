// What every surface that shows an Annotation draws the same way: its quoted
// text, its Excerpt Image, and its page locator. The Annotation View's card and
// the Annotation Popover both render through these, and the Annotation
// Suggester's rows draw their text through the same builder.

import type { ExcerptImage } from "#core/excerpt-image/format.ts";
import type { ExcerptDisplayDemand } from "#desktop/excerpt-image/display.ts";
import type { AnnotationRecord } from "#obsidian/annotation-repository/service.ts";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { isPageNumber } from "@zotlit/db";
import { markupNodes, markupToPlainText } from "@zotlit/db/annotation-markup";
import type { MarkupNode } from "@zotlit/db/annotation-markup";
import { cn } from "@zotlit/obsidian-kit/utils.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { excerptImageOwnership } from "./excerpt-image-state.ts";
import type { ExcerptImageOwnership } from "./excerpt-image-state.ts";

/**
 * The page locator of one Annotation: `p. 2` for a page number, and Zotero's
 * own label as stored for anything else — a roman numeral, a journal page.
 */
export function pageLocator(pageLabel: string): string {
  return isPageNumber(pageLabel)
    ? m.annot_view_page({ page: pageLabel })
    : pageLabel;
}

/** What an Excerpt Image says to a reader who cannot see it. */
export function excerptImageAlt(
  annotation: Pick<AnnotationRecord, "text" | "pageLabel">,
): string {
  const { text, pageLabel } = annotation;
  if (text) return markupToPlainText(text);
  if (pageLabel === null) return m.annot_view_card_image_alt_no_page();
  return isPageNumber(pageLabel)
    ? m.annot_view_card_image_alt({ page: pageLabel })
    : m.annot_view_card_image_alt_label({ label: pageLabel });
}

/**
 * Zotero stores the excerpt as text carrying its reader's inline rich-text tags
 * (`i`/`b`/`sub`/`sup`), so formulas and emphasis draw as elements, and every
 * other character, a `<` included, draws as text.
 */
export function ExcerptText({
  text,
  className,
}: {
  text: string;
  className?: string;
}) {
  const ref = useCallback(
    (el: HTMLParagraphElement | null) => {
      if (!el) return;
      el.empty();
      appendMarkup(el, markupNodes(text));
    },
    [text],
  );
  return <p ref={ref} className={cn(EXCERPT_TEXT_CLASS, className)} />;
}

const EXCERPT_TEXT_CLASS = "zt:select-text";

/**
 * {@link ExcerptText} on a surface built with Obsidian's DOM helpers rather
 * than React, such as a suggestion row: the same rich text,
 * appended to `parent`.
 */
export function appendExcerptText(
  parent: HTMLElement,
  text: string,
  className?: string,
): HTMLParagraphElement {
  const el = parent.createEl("p", { cls: cn(EXCERPT_TEXT_CLASS, className) });
  appendMarkup(el, markupNodes(text));
  return el;
}

function appendMarkup(el: HTMLElement, nodes: readonly MarkupNode[]): void {
  for (const node of nodes) {
    if (typeof node === "string") el.append(node);
    else appendMarkup(el.createEl(node.format), node.children);
  }
}

/**
 * The Excerpt Image a display demand holds, painted from an object URL this
 * picture owns and revokes. While nothing paints it says the image is loading
 * or unavailable; bytes that pass the format check yet fail to decode paint
 * unavailable too, until another image replaces them.
 *
 * @param identity the Annotation and source across pixel changes, so a
 *   replacement keeps painting the previous image of the same Annotation.
 */
export function ExcerptPicture({
  demand,
  identity,
  alt,
  className,
}: {
  demand: ExcerptDisplayDemand;
  identity: string;
  alt: string;
  className?: string;
}) {
  const display = useSyncExternalStore(demand.subscribe, demand.snapshot);
  const owned = useRef<ExcerptImageOwnership | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  /** The image that could not be decoded, which paints unavailable until another replaces it. */
  const [undecodable, setUndecodable] = useState<ExcerptImage | null>(null);
  useEffect(() => {
    const next = excerptImageOwnership({
      held: owned.current,
      display,
      identity,
      create: (image) =>
        URL.createObjectURL(
          new Blob([new Uint8Array(image.bytes)], {
            type: image.format.mimeType,
          }),
        ),
    });
    owned.current = next.owned;
    for (const stale of next.release) URL.revokeObjectURL(stale);
    setUrl(next.owned?.url ?? null);
  }, [display, identity]);
  useEffect(
    () => () => {
      const last = owned.current;
      owned.current = null;
      if (last) URL.revokeObjectURL(last.url);
    },
    [],
  );
  if (url === null && display.status === "reading")
    return <span aria-busy="true">{m.annot_view_image_loading()}</span>;
  if (url === null || undecodable === display.image)
    return <span>{m.annot_view_image_unavailable()}</span>;
  return (
    <img
      className={className}
      src={url}
      onError={() => {
        setUndecodable(display.image);
      }}
      alt={alt}
    />
  );
}
