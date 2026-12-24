// Markdown rendering for an Annotation Card comment.
//
// A comment reaches the card as Markdown → DOM. The extra hop is the point: it
// runs through the same `markupToMarkdown` that the `annotation` template uses,
// so the card previews exactly the text a Literature Note will contain and a
// `**bold**` typed in Zotero reads the same in both places.

import { Keymap, MarkdownRenderChild, MarkdownRenderer } from "obsidian";
import type { App, Component } from "obsidian";

import { markupToMarkdown } from "@zotlit/db/annotation-markup";
import { getLogger } from "@zotlit/plugin-kernel/log.ts";

import { postProcessComment } from "#core/annot-view/comment-postprocess.ts";

const logger = getLogger(["views", "annot-view"]);

export interface CommentRenderDeps {
  app: App;
  /** Owns the rendered children; unloading it tears every comment down. */
  component: Component;
  /**
   * Literature Note the comment's links resolve against, `""` for vault root.
   * Read at render and again at click time, so a note created after the card
   * rendered still anchors its links.
   */
  getSourcePath: () => string;
}

/** Renders `html` into `el`; the returned callback disposes that render. */
export type CommentRenderer = (el: HTMLElement, html: string) => () => void;

export function createCommentRenderer(
  deps: CommentRenderDeps,
): CommentRenderer {
  return (el, html) => {
    const markdown = markupToMarkdown(html);
    let disposed = false;

    el.empty();
    const child = deps.component.addChild(new MarkdownRenderChild(el));
    child.registerDomEvent(el, "click", (evt) =>
      openInternalLink(deps.app, deps.getSourcePath(), evt),
    );
    MarkdownRenderer.render(deps.app, markdown, el, deps.getSourcePath(), child)
      // A render superseded mid-flight has already had its output cleared, so
      // its fixups would land on the replacement's DOM.
      .then(() => {
        if (!disposed) postProcessComment(el);
      })
      .catch((error: unknown) => {
        logger.warn("Failed to render annotation comment", { error });
      });

    return () => {
      disposed = true;
      deps.component.removeChild(child);
    };
  };
}

/**
 * Route clicks on rendered internal links through the workspace so they open in
 * the vault with the usual modifier-key panes. External links keep the default
 * anchor behavior.
 */
function openInternalLink(app: App, sourcePath: string, evt: MouseEvent): void {
  const target = evt.target as Node | null;
  if (!target?.instanceOf(HTMLElement)) return;
  const anchor = target.closest("a.internal-link");
  if (!anchor?.instanceOf(HTMLAnchorElement)) return;
  const href = anchor.dataset.href ?? anchor.getAttribute("href");
  if (!href) return;
  evt.preventDefault();
  void app.workspace.openLinkText(href, sourcePath, Keymap.isModEvent(evt));
}
