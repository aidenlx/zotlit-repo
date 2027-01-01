import { StreamLanguage, forceParsing } from "@codemirror/language";
import { StateEffect } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { WidgetType } from "@codemirror/view";

export class HtmlWidget extends WidgetType {
  readonly html;
  readonly block;
  containerEl: HTMLElement | null = null;

  constructor(html: string, block = false) {
    super();
    this.html = html;
    this.block = block;
  }

  initDOM() {
    const element = document.createElement(this.block ? "div" : "span");
    element.className = "cm-html-embed";
    element.innerHTML = this.html;
    return element;
  }

  toDOM() {
    return (this.containerEl ??= this.initDOM());
  }
}

export function completeSyntaxTree(view: EditorView): void {
  const text = StreamLanguage.define({
    token(stream) {
      stream.skipToEnd();
      return null;
    },
  });
  view.dispatch({ effects: StateEffect.appendConfig.of(text) });
  forceParsing(view, view.state.doc.length, Infinity);
}
