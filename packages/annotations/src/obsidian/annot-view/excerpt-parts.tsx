import type { ExcerptImage } from "#core/excerpt-image/format.ts";
import type { AnnotationRecord } from "#obsidian/annotation-repository/service.ts";
import type { ExcerptDisplayDemand } from "#obsidian/excerpt-image/display.ts";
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
import { cn, lazyClasses } from "@zotlit/obsidian-kit/utils.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import type { ExcerptImageOwnership } from "./excerpt-image-state.ts";
import {
  excerptImageOwnership,
  excerptPictureView,
} from "./excerpt-image-state.ts";

import { readerStatusCopy } from "#obsidian/reader-connection/status.ts";

export function pageLocator(pageLabel: string): string {
  return isPageNumber(pageLabel)
    ? m.annot_view_page({ page: pageLabel })
    : pageLabel;
}

function pageName(pageLabel: string): string {
  return isPageNumber(pageLabel)
    ? m.annot_view_page_name({ page: pageLabel })
    : pageLabel;
}

function openPageName(pageLabel: string | null): string {
  if (pageLabel === null) return m.annot_view_open_page();
  return isPageNumber(pageLabel)
    ? m.annot_view_open_page_number({ page: pageLabel })
    : m.annot_view_open_page_label({ label: pageLabel });
}

export function pageChipPresentation(
  page: string | null,
  backlink: string | undefined,
) {
  if (backlink)
    return { kind: "link", href: backlink, name: openPageName(page) } as const;
  if (page) return { kind: "image", name: pageName(page) } as const;
  return { kind: "unlabelled" } as const;
}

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
  return <p ref={ref} className={cn(EXCERPT_TEXT_CLASS(), className)} />;
}

const EXCERPT_TEXT_CLASS = lazyClasses(() => cn("zt:select-text"));

export function appendExcerptText(
  parent: HTMLElement,
  text: string,
  className?: string,
): HTMLParagraphElement {
  const el = parent.createEl("p", { cls: cn(EXCERPT_TEXT_CLASS(), className) });
  appendMarkup(el, markupNodes(text));
  return el;
}

function appendMarkup(el: HTMLElement, nodes: readonly MarkupNode[]): void {
  for (const node of nodes) {
    if (typeof node === "string") el.append(node);
    else appendMarkup(el.createEl(node.format), node.children);
  }
}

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
  const [shown, setShown] = useState<ExcerptImageOwnership | null>(null);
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
    setShown(next.owned);
  }, [display, identity]);
  useEffect(
    () => () => {
      const last = owned.current;
      owned.current = null;
      if (last) URL.revokeObjectURL(last.url);
    },
    [],
  );
  const view = excerptPictureView({ owned: shown, display, undecodable });
  if (view.kind === "reading")
    return <span aria-busy="true">{m.annot_view_image_loading()}</span>;
  const action =
    view.kind === "unavailable" && view.missingReader
      ? readerStatusCopy(view.missingReader).action
      : null;
  if (action)
    return (
      <span className="zt:flex zt:flex-wrap zt:items-center zt:gap-2">
        <span>{m.annot_view_image_needs_reader()}</span>
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            demand.runReaderAction(action);
          }}
        >
          {action.label}
        </button>
      </span>
    );
  if (view.kind === "unavailable")
    return <span>{m.annot_view_image_unavailable()}</span>;
  return (
    <img
      className={cn(
        "zt:h-[var(--zt-excerpt-image-height,auto)] zt:w-[var(--zt-excerpt-image-width,auto)] zt:max-w-full",
        className,
      )}
      src={view.owned.url}
      onError={() => {
        setUndecodable(view.owned.image);
      }}
      alt={alt}
    />
  );
}
