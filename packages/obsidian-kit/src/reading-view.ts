import { EditorView } from "@codemirror/view";
import { Effect } from "effect";
import type {
  Editor,
  EditorRange,
  LivePreviewWidget,
  MarkdownPostProcessorContext,
  MarkdownView,
} from "obsidian";
import { MarkdownRenderChild } from "obsidian";

import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";

export function isDraftMarkdown(element: HTMLElement): boolean {
  return element.closest("[data-zotlit-draft]") !== null;
}

export function markdownViewOf(
  views: readonly MarkdownView[],
  element: HTMLElement,
): MarkdownView | null {
  return views.find((view) => view.containerEl.contains(element)) ?? null;
}

export interface SectionRange {
  from: number;
  to: number;
}

export function sectionRange(
  ctx: MarkdownPostProcessorContext,
  el: HTMLElement,
): SectionRange | null {
  const info = ctx.getSectionInfo(el);
  if (info === null) return null;
  return {
    from: lineStart(info.text, info.lineStart),
    to: lineStart(info.text, info.lineEnd + 1),
  };
}

function lineStart(text: string, line: number): number {
  let offset = 0;
  for (let index = 0; index < line; index += 1) {
    const next = text.indexOf("\n", offset);
    if (next === -1) return text.length;
    offset = next + 1;
  }
  return offset;
}

export function rerenderReadingViews(views: readonly MarkdownView[]): number {
  for (const view of views) {
    view.previewMode.rerender(true);
    rerenderLivePreviewBlocks(view.editor);
  }
  return views.length;
}

const FIND_MATCH = "obsidian-search-match-highlight";

/**
 * The reading renderer also draws these blocks, and Obsidian keeps each one until its text changes.
 * Obsidian takes a table or callout with a find match out of the decorations, so the matches are off meanwhile.
 */
function rerenderLivePreviewBlocks(editor: Editor): void {
  const { cm } = editor;
  const matches: EditorRange[] = [];
  for (const { from, to, value } of decorationsIn(cm)) {
    const { class: style } = value.spec as { class?: string };
    if (style !== FIND_MATCH) continue;
    matches.push({
      from: editor.offsetToPos(from),
      to: editor.offsetToPos(to),
    });
  }
  editor.addHighlights([], FIND_MATCH, true);
  for (const { value } of decorationsIn(cm)) {
    const { widget } = value.spec as { widget?: LivePreviewWidget };
    if (widget === undefined) continue;
    for (const cell of widget.rows?.flat() ?? []) {
      cell.dirty = true;
      widget.rerenderCell?.(cell);
    }
    widget.child?.previewMode?.renderer.rerender(true);
    if (widget.clazz === "cm-callout") widget.text = "";
  }
  editor.addHighlights(matches, FIND_MATCH);
}

/** Obsidian gives its blocks and find matches as sets. Its Vim search marks matches with the same class, through a function. */
function* decorationsIn(cm: EditorView) {
  for (const source of cm.state.facet(EditorView.decorations)) {
    if (typeof source === "function") continue;
    for (const cursor = source.iter(); cursor.value; cursor.next()) {
      yield { from: cursor.from, to: cursor.to, value: cursor.value };
    }
  }
}

interface LiveSection {
  path: string;
  show: Effect.Effect<void>;
}

export class LiveSections {
  readonly #sections = new Map<HTMLElement, LiveSection>();

  hold(
    el: HTMLElement,
    ctx: MarkdownPostProcessorContext,
    show: Effect.Effect<void>,
  ): void {
    const held = this.#sections.get(el);
    if (held !== undefined) {
      held.show = show;
      return;
    }
    this.#sections.set(el, { path: ctx.sourcePath, show });
    const child = new MarkdownRenderChild(el);
    child.onunload = () => {
      this.#sections.delete(el);
    };
    ctx.addChild(child);
  }

  refresh(path?: string): Effect.Effect<void> {
    const sections = this.#sections;
    return Effect.gen(function* () {
      let count = 0;
      for (const section of sections.values()) {
        if (path !== undefined && section.path !== path) continue;
        yield* section.show;
        count += 1;
      }
      yield* Effect.logTrace("Refreshed live sections").pipe(
        Effect.annotateLogs({ path, count }),
      );
    }).pipe(withLogCategory("reading-view"));
  }
}
