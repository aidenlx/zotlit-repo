/** @jsxImportSource preact */
import type { ChromeModel } from "#/core/chrome/model.ts";
import type { Sides } from "#/core/shell/free-area.ts";
import type { PageBox } from "#/core/types.ts";
import type { JSX } from "preact";
import { render } from "preact";
import { useState } from "preact/hooks";

import { useChrome } from "#/core/chrome/model.ts";
import { IconButton } from "#/core/chrome/native/icon-button.tsx";
import { byMark, GAP, withinPane } from "#/core/chrome/panel-place.ts";
import { ChromeProvider } from "#/core/chrome/provider.tsx";

export interface PopupContent {
  readonly id: string;
  readonly label: string;
  readonly contents: string;
  readonly title: string;
  readonly date: string | null;
  readonly copyText: () => string;
}

function Popup(props: { readonly content: PopupContent }): JSX.Element {
  const { content } = props;
  const { host, actions } = useChrome();
  const [copied, setCopied] = useState(false);
  return (
    <div
      data-zpr-part="annotation-popup"
      data-annotation-id={content.id}
      role="dialog"
      aria-label={content.label}
      aria-description={content.contents}
      className="zpr:pointer-events-auto zpr:absolute zpr:top-(--zpr-card-top) zpr:left-(--zpr-card-left) zpr:z-30 zpr:flex zpr:max-h-(--zpr-card-height) zpr:w-(--zpr-popup-width) zpr:max-w-(--zpr-card-width) zpr:flex-col zpr:gap-1 zpr:rounded-md zpr:border zpr:border-border zpr:bg-pop zpr:p-3 zpr:text-sm zpr:text-foreground zpr:shadow-md zpr:ring-accent zpr:outline-none zpr:focus-visible:ring-2"
    >
      {content.contents && (
        <p
          data-zpr-part="annotation-contents"
          className="zpr:min-h-0 zpr:overflow-y-auto zpr:overscroll-contain zpr:whitespace-pre-wrap zpr:break-words"
        >
          {content.contents}
        </p>
      )}
      <div className="zpr:flex zpr:shrink-0 zpr:items-center zpr:text-xs zpr:text-muted">
        <span className="zpr:min-w-0 zpr:flex-1 zpr:truncate">
          {[content.title, content.date].filter(Boolean).join(" · ")}
        </span>
        <IconButton
          icon={copied ? "lucide-check" : "lucide-copy"}
          part="annotation-copy"
          label={host.t("pdf_reader_copy_annotation")}
          onClick={() => {
            void host.copy(content.copyText()).then(() => setCopied(true));
          }}
        />
        <IconButton
          icon="lucide-x"
          part="annotation-close"
          label={host.t("pdf_reader_close")}
          onClick={() => actions.send({ type: "close-card" })}
        />
      </div>
    </div>
  );
}

export interface AnnotationPopup extends Disposable {
  readonly element: HTMLElement;
  place(): void;
}

/** In percent of the page, because a canvas draws the page and the card at a scale. */
function placeCard(
  card: HTMLElement,
  at: {
    readonly page: DOMRect;
    readonly mark: DOMRect;
    readonly pane: DOMRect;
    readonly free: Sides;
  },
): void {
  const { page, mark, pane, free } = at;
  const { style } = card;
  const across = (length: number) => `${(100 * length) / page.width}%`;
  const down = (length: number) => `${(100 * length) / page.height}%`;
  style.setProperty(
    "--zpr-card-width",
    across(free.right - free.left - 2 * GAP),
  );
  style.setProperty(
    "--zpr-card-height",
    down(free.bottom - free.top - 2 * GAP),
  );
  const { width, height } = card.getBoundingClientRect();
  const markIsScrolledAway = mark.bottom <= pane.top || mark.top >= pane.bottom;
  const room = markIsScrolledAway
    ? { ...free, top: -Infinity, bottom: Infinity }
    : free;
  const place = withinPane(byMark(room), () => free);
  const { left, top } = place({ anchor: mark, width, height });
  style.setProperty("--zpr-card-left", across(left - page.left));
  style.setProperty("--zpr-card-top", down(top - page.top));
}

export function showPopup(
  layer: HTMLElement,
  popup: {
    readonly model: ChromeModel;
    readonly content: PopupContent;
    readonly box: PageBox;
    readonly scroller: HTMLElement;
    readonly free: () => Sides;
  },
): AnnotationPopup {
  const { model, content, box, scroller, free } = popup;
  const { ownerDocument } = layer;
  const mark = ownerDocument.createElement("div");
  mark.className = "zpr:absolute";
  Object.assign(mark.style, box);
  const container = ownerDocument.createElement("div");
  layer.append(mark, container);
  render(
    <ChromeProvider model={model}>
      <Popup content={content} />
    </ChromeProvider>,
    container,
  );
  const element = container.firstElementChild as HTMLElement;
  const place = () => {
    if (!element.isConnected) return;
    placeCard(element, {
      page: layer.getBoundingClientRect(),
      mark: mark.getBoundingClientRect(),
      pane: scroller.getBoundingClientRect(),
      free: free(),
    });
  };
  place();
  return {
    element,
    place,
    [Symbol.dispose]: () => {
      render(null, container);
      container.remove();
      mark.remove();
    },
  };
}
