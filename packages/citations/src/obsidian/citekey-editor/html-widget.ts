import type { Range } from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";

import type { PandocTextSpan } from "@zotlit/templates/pandoc-citation";

interface ObsidianHtmlWidget extends WidgetType {
  readonly html: string;
}

const isObsidianHtmlWidget = (
  widget: WidgetType | undefined,
): widget is ObsidianHtmlWidget =>
  widget !== undefined && "html" in widget && "initDOM" in widget;

type ReplaceSpec = Parameters<typeof Decoration.replace>[0];

const SLOT = "data-zt-citation-slot";

class HtmlCitationsWidget extends WidgetType {
  readonly #native;
  readonly #source;
  readonly #citations;

  constructor(
    native: ObsidianHtmlWidget,
    source: string,
    citations: readonly WidgetType[],
  ) {
    super();
    this.#native = native;
    this.#source = source;
    this.#citations = citations;
  }

  eq(other: HtmlCitationsWidget): boolean {
    return (
      this.#sameSource(other) &&
      this.#citations.every((widget, i) => widget.eq(other.#citations[i]!))
    );
  }

  updateDOM(dom: HTMLElement, view: EditorView, from: this): boolean {
    if (!this.#sameSource(from)) return false;
    this.#fill(dom, view);
    return true;
  }

  toDOM(view: EditorView): HTMLElement {
    // It inherits the position, which Obsidian moves on each edit and a click selects.
    const widget = Object.assign(
      Object.create(this.#native) as ObsidianHtmlWidget,
      {
        html: this.#source,
        containerEl: null,
        resizeObserver: null,
      },
    );
    const dom = widget.toDOM(view);
    this.#fill(dom, view);
    return dom;
  }

  get estimatedHeight(): number {
    return this.#native.estimatedHeight;
  }

  #sameSource(other: HtmlCitationsWidget): boolean {
    return other.#native === this.#native && other.#source === this.#source;
  }

  #fill(dom: HTMLElement, view: EditorView): void {
    for (const slot of dom.querySelectorAll(`[${SLOT}]`)) {
      const widget = this.#citations[Number(slot.getAttribute(SLOT))]!;
      const drawn = slot.firstElementChild as HTMLElement | null;
      if (!drawn || !widget.updateDOM(drawn, view, widget))
        slot.replaceChildren(widget.toDOM(view));
    }
  }
}

export function htmlCitations<C extends PandocTextSpan>(
  view: EditorView,
  citations: readonly C[],
  widgetOf: (citation: C) => WidgetType | null,
): Range<Decoration>[] {
  const { state, viewport } = view;
  const found: Range<Decoration>[] = [];
  const visit = (from: number, to: number, { spec }: { spec: ReplaceSpec }) => {
    if (!isObsidianHtmlWidget(spec.widget)) return;
    const widgets: WidgetType[] = [];
    let source = "";
    let at = from;
    for (const citation of citations) {
      if (citation.start < from || citation.end > to) continue;
      const widget = widgetOf(citation);
      if (widget === null) continue;
      source += `${state.sliceDoc(at, citation.start)}<span ${SLOT}="${widgets.length}"></span>`;
      widgets.push(widget);
      at = citation.end;
    }
    if (widgets.length === 0) return;
    // Obsidian replaces the whole line of an element that has only spaces beside it.
    source = (source + state.sliceDoc(at, to)).trim();
    const widget = new HtmlCitationsWidget(spec.widget, source, widgets);
    found.push(Decoration.replace({ ...spec, widget }).range(from, to));
  };
  for (const set of state.facet(EditorView.decorations)) {
    if (typeof set !== "function")
      set.between(viewport.from, viewport.to, visit);
  }
  return found;
}
