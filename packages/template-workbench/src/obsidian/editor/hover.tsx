import type { Suggestion, SuggestionSource } from "#core/language/index.ts";
import type { EditorView, Rect, ViewUpdate } from "@codemirror/view";
import { ViewPlugin } from "@codemirror/view";
import type { HoverParent, Point } from "obsidian";
import { flushSync } from "react-dom";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";

import { SingletonHoverPopover } from "@zotlit/obsidian-kit/singleton-hover-popover.ts";
import { themeHook } from "@zotlit/plugin-kernel/theme-hooks.ts";

import type { TemplateHoverCard } from "./hover-visit.ts";
import { TemplateHoverVisit, TEMPLATE_HOVER_WAIT_TIME } from "./hover-visit.ts";

import { hoverHint } from "#core/language/semantics.ts";

class TemplateHoverPopover
  extends SingletonHoverPopover
  implements TemplateHoverCard
{
  #root: Root | null;
  readonly #box: () => Rect | null;
  constructor(
    parent: HoverParent,
    token: HTMLElement,
    card: { option: Suggestion; box: () => Rect | null },
  ) {
    super(parent, token, TEMPLATE_HOVER_WAIT_TIME);
    this.#box = card.box;
    const mount = this.hoverEl.createDiv({
      cls: ["zt-root", themeHook.templateHover],
    });
    this.#root = createRoot(mount);
    this.#root.render(<HoverFacts option={card.option} />);
    this.watchResize(mount);
    this.register(() => {
      this.#root?.unmount();
      this.#root = null;
    });
    this.load();
  }

  render(option: Suggestion): void {
    flushSync(() => this.#root?.render(<HoverFacts option={option} />));
    if (this.hoverEl.isConnected) this.position();
  }

  get shown(): boolean {
    return this.hoverEl.isConnected;
  }

  contains(node: Node): boolean {
    return this.hoverEl.contains(node);
  }

  override position(): void {
    const box = this.#box();
    this.staticPos = templateHoverAnchor(box);
    super.position();
    if (!box) return;
    const card = this.hoverEl.getBoundingClientRect();
    const top = templateHoverTop(box, card);
    if (top !== null) this.hoverEl.style.top = `${top}px`;
  }
}

function HoverFacts({ option }: { option: Suggestion }) {
  const facts = templateHoverFacts(option);
  return (
    <div className="zt:flex zt:flex-col zt:gap-2 zt:p-2 zt:text-sm zt:leading-normal zt:break-words zt:select-text">
      <div className="zt:flex zt:flex-wrap zt:items-baseline zt:gap-x-2 zt:gap-y-0.5">
        <strong className="zt:max-w-full zt:min-w-0">{facts.title}</strong>
        {facts.type && (
          <span className="zt:max-w-full zt:min-w-0 zt:font-mono zt:text-xs zt:text-muted-foreground">
            {facts.type}
          </span>
        )}
      </div>
      <p>{facts.detail}</p>
      {facts.syntax && (
        <code className="zt:block zt:font-mono zt:text-xs zt:break-words zt:whitespace-pre-wrap">
          {facts.syntax}
        </code>
      )}
      {facts.example !== undefined && (
        <code className="zt:block zt:max-h-48 zt:overflow-auto zt:font-mono zt:text-xs zt:break-words zt:whitespace-pre-wrap zt:text-muted-foreground">
          {facts.example}
        </code>
      )}
    </div>
  );
}

export function templateHoverFacts(option: Suggestion) {
  return {
    title: option.path ?? option.displayLabel ?? option.label,
    type: option.type,
    detail: option.detail,
    syntax: option.syntax,
    example: option.example,
  };
}

export function templateHoverAnchor(box: Rect | null): Point | null {
  return box ? { x: box.left, y: (box.top + box.bottom) / 2 } : null;
}

export function templateHoverTop(
  box: Rect,
  card: Pick<DOMRect, "top" | "bottom" | "height">,
): number | null {
  if (card.top >= box.bottom) return box.bottom + 4;
  if (card.bottom <= box.top) return box.top - card.height - 4;
  return null;
}

export function pointerOverTemplateRange(
  start: Rect | null,
  end: Rect | null,
  point: Pick<MouseEvent, "clientX" | "clientY">,
): boolean {
  return (
    !!start &&
    !!end &&
    point.clientX >= Math.min(start.left, end.left) &&
    point.clientX <= Math.max(start.right, end.right) &&
    point.clientY >= start.top &&
    point.clientY <= end.bottom
  );
}

export function templateHover(read: SuggestionSource, parent: HoverParent) {
  return ViewPlugin.fromClass(
    class {
      readonly #visit: TemplateHoverVisit;
      readonly view: EditorView;

      constructor(view: EditorView) {
        this.view = view;
        this.#visit = new TemplateHoverVisit((candidate, closed) => {
          const opened = new TemplateHoverPopover(parent, candidate.target, {
            option: candidate.option,
            box: () => this.#box(),
          });
          opened.register(closed);
          return opened;
        });

        view.contentDOM.addEventListener("mouseout", this.#handoff, true);
      }

      readonly #handoff = (event: MouseEvent) => {
        if (this.#visit.active) this.move(event, event.relatedTarget);
      };

      update(update: ViewUpdate) {
        if (update.docChanged || update.selectionSet || update.focusChanged)
          this.close();
      }

      move(event: MouseEvent, element = event.target) {
        const node = element as Node | null;
        const target = node?.instanceOf(HTMLElement)
          ? node.closest<HTMLElement>(".cm-line span, .cm-line")
          : null;
        if (!target || !this.view.contentDOM.contains(target)) {
          this.#visit.rest(null);
          return;
        }
        const position = this.view.posAtCoords({
          x: event.clientX,
          y: event.clientY,
        });
        if (position !== null && this.#visit.holds(target, position)) return;
        const config = position === null ? null : read(position);
        const hint =
          config && position !== null
            ? hoverHint(this.view.state.doc.toString(), position, config)
            : null;
        const option = hint?.options[0];
        if (!hint || !option || !this.#over(hint, event)) {
          this.#visit.rest(target);
          return;
        }
        this.#visit.visit({
          target,
          range: { from: hint.from, to: hint.to },
          option,
          win: this.view.dom.win,
        });
      }

      #box(): Rect | null {
        return this.#visit.range === null
          ? null
          : this.view.coordsAtPos(this.#visit.range.from, 1);
      }

      #over(range: { from: number; to: number }, event: MouseEvent): boolean {
        const start = this.view.coordsAtPos(range.from, 1);
        const end = this.view.coordsAtPos(range.to, -1);
        return pointerOverTemplateRange(start, end, event);
      }

      close() {
        this.#visit.close();
      }

      leave(event: MouseEvent) {
        const relatedTarget = event.relatedTarget as Node | null;
        this.#visit.leave(
          relatedTarget?.instanceOf(Node) ? relatedTarget : null,
        );
      }

      destroy() {
        this.view.contentDOM.removeEventListener(
          "mouseout",
          this.#handoff,
          true,
        );
        this.close();
      }
    },
    {
      eventObservers: {
        mousemove(event) {
          this.move(event);
        },
        mouseleave(event) {
          this.leave(event);
        },
        mousedown() {
          this.close();
        },
        keydown() {
          this.close();
        },
        scroll() {
          this.close();
        },
      },
    },
  );
}
