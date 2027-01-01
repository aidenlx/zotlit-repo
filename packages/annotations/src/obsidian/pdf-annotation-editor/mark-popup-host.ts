import type { PopupQuestion } from "#obsidian/annotation-repository/notices.ts";
import { Effect } from "effect";
import type { HoverParent } from "obsidian";
import type { ReactNode } from "react";
import { createElement, Fragment } from "react";

import { keyboardHeight } from "@zotlit/obsidian-kit/keyboard-height.ts";
import { hasActiveMenu } from "@zotlit/obsidian-kit/menu.ts";
import { watch } from "@zotlit/obsidian-kit/view-atoms.ts";
import {
  logServices,
  withLogCategory,
} from "@zotlit/plugin-kernel/effect-log.ts";
import { windowOf } from "@zotlit/ui/window-of.ts";

import type { PopupAnchor, Span } from "./mark-popup.tsx";
import { MarkPopup, scrollToText } from "./mark-popup.tsx";
import type { ReaderSurface } from "./reader-surface-model.ts";
import { current } from "./reader-surface-model.ts";
import type {
  Floating,
  PopuplessFloating,
  ReaderSurfaceState,
} from "./reader-surface-state.ts";
import {
  drawsNoPopup,
  hasWords,
  selectFloatingHead,
  selectCanShowQuestion,
} from "./reader-surface-state.ts";

export interface MarkPopupVariant {
  anchor: () => PopupAnchor | null;
  text: () => Span | null;
  render: (content: HTMLElement) => ReactNode | undefined;
  unanchored?: (popup: { wasOpen: boolean }) => void;
}

export interface MarkPopupHostDeps {
  parent: HoverParent;
  doc: () => Document;
  surface: ReaderSurface;
  viewEl: HTMLElement;
  pagesEl: () => HTMLElement | null;
  scrollBy: (pixels: number) => void;
  paperInView: () => Span;
  shown: () => boolean;
  variants: Record<
    Exclude<Floating["kind"], PopuplessFloating["kind"]>,
    MarkPopupVariant
  >;
}

export class MarkPopupHost implements Disposable {
  readonly #deps;
  readonly #surfaces = new DisposableStack();
  #popup: MarkPopup | null = null;
  #changedWhileCovered = false;
  #scrolledFor: string | null = null;

  constructor(deps: MarkPopupHostDeps) {
    this.#deps = deps;
    this.#surfaces.defer(
      watch(deps.surface.registry, deps.surface.model.popup, () => {
        this.#place({ refresh: true });
        this.#scrollToText();
      }),
    );
    this.#followKeyboard();
    this.#place({ refresh: false });
  }

  contains(node: Node | null): boolean {
    const hoverEl = this.#popup?.hoverEl;
    if (!hoverEl) return false;
    return hoverEl.contains(node) || hasActiveMenu(hoverEl);
  }

  question(annotationKey: string): PopupQuestion {
    if (this.#popup === null || !this.#deps.shown()) return null;
    const state = current(this.#deps.surface);
    if (selectFloatingHead(state).key !== annotationKey) return null;
    return selectCanShowQuestion(state, annotationKey)
      ? "shown"
      : "after-comment";
  }

  sync(): void {
    this.#place({ refresh: false });
  }

  [Symbol.dispose](): void {
    this.#surfaces.dispose();
    this.#hide();
  }

  /**
   * The keyboard of a phone opens and closes under an open popup. While it
   * moves, Obsidian gives the view its full height and `--keyboard-height`
   * changes alone, so the size of the view does not tell each step.
   */
  #followKeyboard(): void {
    const { viewEl, doc } = this.#deps;
    const sync = () => {
      this.sync();
      this.#scrollToText();
      this.#showField();
    };
    const size = new (windowOf(viewEl).ResizeObserver)(sync);
    size.observe(viewEl);
    this.#surfaces.defer(() => size.disconnect());
    const height = new MutationObserver(sync);
    height.observe(doc().documentElement, { attributeFilter: ["style"] });
    this.#surfaces.defer(() => height.disconnect());
  }

  #scrollToText(): void {
    const { surface, variants, doc, pagesEl } = this.#deps;
    const state = current(surface);
    const popup = this.#popup;
    const pages = pagesEl();
    const keyboard = keyboardHeight(doc());
    const field = popup && keyboard > 0 ? openField(state) : null;
    if (field === null || field === this.#scrolledFor) {
      this.#scrolledFor = field;
      return;
    }
    if (!popup || !pages || drawsNoPopup(state.floating)) return;
    const box = pages.getBoundingClientRect();
    const keyboardMoves =
      box.bottom > windowOf(pages).innerHeight - keyboard + 1;
    if (keyboardMoves) return;
    this.#scrolledFor = field;
    const text = variants[state.floating.kind].text();
    if (text) {
      const { free, hoverEl } = popup;
      const paper = this.#deps.paperInView();
      const pixels = scrollToText(text, {
        popup: hoverEl.getBoundingClientRect(),
        pages: {
          top: Math.max(paper.top, free.top),
          bottom: Math.min(paper.bottom, free.bottom),
        },
      });
      this.#deps.scrollBy(pixels);
      this.sync();
    }
    this.#showField();
  }

  #showField(): void {
    this.#popup?.hoverEl
      .querySelector(":focus")
      ?.scrollIntoView({ block: "nearest" });
  }

  #place(options: { refresh: boolean }): void {
    const state = current(this.#deps.surface);
    const { floating } = state;
    const adjusting =
      floating.kind === "create" && floating.step === "adjusting";
    const variant =
      drawsNoPopup(floating) ||
      adjusting ||
      (floating.kind === "selected" &&
        (floating.quiet ||
          (floating.adjust !== undefined &&
            floating.adjust.phase !== "saving")))
        ? null
        : this.#deps.variants[floating.kind];
    // A scroll syncs once a frame: with no popup open and none wanted, skip
    // the layout read of shown().
    if (!variant && !this.#popup) return;
    const covered = !this.#deps.shown();
    this.#popup?.hoverEl.toggleAttribute("data-zt-covered", covered);
    if (covered) {
      this.#changedWhileCovered ||= options.refresh;
      return;
    }
    const refresh = options.refresh || this.#changedWhileCovered;
    this.#changedWhileCovered = false;
    const anchor = variant?.anchor() ?? null;
    const head = selectFloatingHead(state);
    const keyboardCoversMark = !anchor && keyboardHeight(this.#deps.doc()) > 0;
    const docks =
      keyboardCoversMark &&
      !adjusting &&
      this.#popup !== null &&
      holdsField(state);
    const action =
      !anchor && !docks
        ? this.#popup && "hide"
        : !this.#popup
          ? "open"
          : refresh
            ? "refresh"
            : null;
    if (action)
      Effect.runSyncWith(logServices)(
        Effect.logDebug("Mark Popup placed").pipe(
          Effect.annotateLogs({
            action,
            kind: head.kind,
            key: head.key,
            commenting: head.commenting,
            tagging: head.tagging,
          }),
          withLogCategory("pdf-annotation-editor"),
        ),
      );
    if (this.#popup && (anchor || docks)) {
      if (refresh) this.#popup.refresh();
      if (anchor) this.#popup?.retarget(anchor);
      else this.#popup?.dockAtBottom();
      return;
    }
    if (!anchor) {
      const wasOpen = this.#popup !== null;
      this.#hide();
      if (variant) variant.unanchored?.({ wasOpen });
      return;
    }
    const popup: MarkPopup = new MarkPopup({
      parent: this.#deps.parent,
      anchor,
      doc: this.#deps.doc,
      render: (content) => this.#render(content),
      onHide: () => {
        if (this.#popup === popup) this.#popup = null;
      },
    });
    this.#popup = popup;
    popup.open();
  }

  #render(content: HTMLElement): ReactNode | undefined {
    const state = current(this.#deps.surface);
    const { floating } = state;
    if (drawsNoPopup(floating)) return undefined;
    const view = this.#deps.variants[floating.kind].render(content);
    if (view === undefined) return undefined;
    const { kind, markId } = selectFloatingHead(state);
    const shown = floating.kind === "create" ? floating.key : markId;
    return createElement(Fragment, { key: `${kind}:${shown}` }, view);
  }

  #hide(): void {
    const popup = this.#popup;
    this.#popup = null;
    popup?.hide();
  }
}

function openField(state: ReaderSurfaceState): string | null {
  const { kind, markId, commenting, tagging } = selectFloatingHead(state);
  if (!commenting && !tagging) return null;
  return `${tagging ? "tags" : "comment"} of ${kind} ${markId}`;
}

function holdsField(state: ReaderSurfaceState): boolean {
  const { floating } = state;
  const { commenting, tagging } = selectFloatingHead(state);
  return (
    commenting || tagging || (floating.kind === "create" && hasWords(floating))
  );
}
