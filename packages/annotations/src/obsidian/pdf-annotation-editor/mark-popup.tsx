import type { Decision } from "#obsidian/annot-view/card-conflict.ts";
import type {
  CardBlock,
  CardControl,
  HeldDraft,
  VerbBlocks,
} from "#obsidian/annot-view/card-controls.ts";
import type {
  CommentEntry,
  EditorSheetSlotProps,
} from "#obsidian/annot-view/comment-parts.tsx";
import type { CommentRenderer } from "#obsidian/annot-view/comment-render.ts";
import type {
  ConflictActions,
  TextDraftActions,
} from "#obsidian/annot-view/editor-sheet.ts";
import type { UnsentStatus } from "#obsidian/annotation-repository/core/model.ts";
import type { AnnotationRecord } from "#obsidian/annotation-repository/service.ts";
import type { MutationState } from "#obsidian/annotation-repository/write.ts";
import type { App, HoverParent, IconName } from "obsidian";
import type { CSSProperties, ReactNode } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";

import { AppContext } from "@zotlit/obsidian-kit/app-context.ts";
import { IconButton } from "@zotlit/obsidian-kit/components/obsidian/icon-button.tsx";
import { HoverPopover } from "@zotlit/obsidian-kit/hover-popover.ts";
import { cn, lazyClasses, tooltipAttrs } from "@zotlit/obsidian-kit/utils.ts";
import { themeHook } from "@zotlit/plugin-kernel/theme-hooks.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { windowOf } from "@zotlit/ui/window-of.ts";

import type { Point } from "./hit-test.ts";
import type { MarkPopupTagSectionProps } from "./mark-popup-tags.tsx";
import { MarkPopupTagSection } from "./mark-popup-tags.tsx";

import { cardControls } from "#obsidian/annot-view/card-controls.ts";
import {
  CommentView,
  ConflictPanelSlot,
  EditorSheetSlot,
  HeldDraftSlot,
  UnsentMark,
} from "#obsidian/annot-view/comment-parts.tsx";
import { copiedText } from "#obsidian/annot-view/copied-text.ts";
import { commentFrameClass } from "#obsidian/annot-view/editor-sheet.ts";
import "./style.css";

const CONTENT_CLASSES = lazyClasses(() => [
  cn("zt:flex"),
  cn("zt:overflow-y-auto"),
  cn("zt:p-1"),
]);

export type MarkPopupVerbId = "color" | "tags" | "copy" | "delete" | "reveal";

export type MarkPopupControlId = MarkPopupVerbId | "stack";

export type MarkPopupActivate = (
  id: MarkPopupControlId,
  node: HTMLElement,
) => void;

export interface MarkPopupVerb {
  id: MarkPopupVerbId;
  icon: IconName;
  tooltip: string;
  disabled: boolean;
  pressed: boolean | null;
}

export interface MarkStack {
  index: number;
  total: number;
}

export interface MarkPopupStepper {
  tooltip: string;
  text: string;
}

export interface MarkPopupRow {
  verbs: readonly MarkPopupVerb[];
  color: string | null;
  stepper: MarkPopupStepper | null;
  comment: CardControl | null;
  waiting: UnsentStatus | null;
}

export interface MarkPopupRowInput {
  annotation: AnnotationRecord;
  blocks: VerbBlocks;
  mutation: MutationState;
  unsent: UnsentStatus | null;
  stack: MarkStack;
  tagging: boolean;
  offers: MarkPopupOffers;
  now: Temporal.Instant;
}

export interface MarkPopupOffers {
  edits: boolean;
  reveal: boolean;
}

export function markPopupRow({
  annotation,
  blocks,
  mutation,
  unsent,
  stack,
  tagging,
  offers,
}: MarkPopupRowInput): MarkPopupRow {
  const { comment, ...controls } = cardControls({
    blocks,
    mutation,
    hasTags: annotation.tags.length > 0,
    type: annotation.type,
  });
  const editing = (
    id: MarkPopupVerbId,
    icon: IconName,
    { disabled, blocked, tooltip }: CardControl,
  ) => ({
    id,
    icon,
    tooltip: blocked?.reason ?? tooltip,
    disabled: disabled || blocked !== null,
    pressed: null,
  });
  const copy: MarkPopupVerb = {
    id: "copy",
    icon: "copy",
    tooltip: m.annot_view_menu_copy_text(),
    disabled: copiedText([annotation]) === "",
    pressed: null,
  };
  const reveal: MarkPopupVerb = {
    id: "reveal",
    icon: "panel-right-open",
    tooltip: m.pdf_mark_popup_reveal(),
    disabled: false,
    pressed: null,
  };
  return {
    color: annotation.color,
    comment: offers.edits ? comment : null,
    waiting: unsent?.kind === "waiting" ? unsent : null,
    verbs: [
      ...(offers.edits
        ? [
            editing("color", "palette", controls.color),
            { ...editing("tags", "tag", controls.tags), pressed: tagging },
            copy,
            editing("delete", "trash-2", controls.delete),
          ]
        : copy.disabled
          ? []
          : [copy]),
      ...(offers.reveal ? [reveal] : []),
    ],
    stepper:
      stack.total > 1
        ? {
            tooltip: m.pdf_mark_popup_next_in_stack({
              position: stack.index + 1,
              total: stack.total,
            }),
            text: `${stack.index + 1}/${stack.total}`,
          }
        : null,
  };
}

export function popupHolds(input: MarkPopupRowInput): boolean {
  const { verbs, stepper } = markPopupRow(input);
  return (
    verbs.length > 0 ||
    stepper !== null ||
    input.unsent !== null ||
    input.annotation.tags.length > 0
  );
}

export function MarkPopupVerbs({
  row: { verbs, color, stepper, waiting },
  activate,
}: {
  row: MarkPopupRow;
  activate: MarkPopupActivate;
}) {
  return (
    <>
      {verbs.map((verb) => (
        <MarkPopupControl
          key={verb.id}
          {...verb}
          color={verb.id === "color" ? color : null}
          onActivate={(node) => activate(verb.id, node)}
        />
      ))}
      {stepper && (
        <MarkPopupControl
          key="stack"
          id="stack"
          icon="chevrons-right"
          tooltip={stepper.tooltip}
          onActivate={(node) => activate("stack", node)}
        >
          <span className="zt:text-xs zt:tabular-nums">{stepper.text}</span>
        </MarkPopupControl>
      )}
      {waiting && (
        <UnsentMark
          unsent={waiting}
          className="zt:absolute zt:inset-y-0 zt:start-full zt:ms-1"
        />
      )}
    </>
  );
}

const TINTED = lazyClasses(() => cn("zt:[&_svg]:text-(--zt-verb-color)"));

export interface MarkPopupControlProps {
  id: string;
  icon: IconName;
  tooltip: string;
  disabled?: boolean;
  color?: string | null;
  pressed?: boolean | null;
  cls?: readonly string[];
  children?: ReactNode;
  onActivate: (node: HTMLElement) => void;
}

export function MarkPopupControl({
  id,
  icon,
  tooltip,
  disabled = false,
  color = null,
  pressed = null,
  cls,
  children,
  onActivate,
}: MarkPopupControlProps) {
  const style =
    color === null
      ? undefined
      : ({ "--zt-verb-color": color } as CSSProperties);
  return (
    <IconButton
      icon={icon}
      blocked={disabled}
      pressed={pressed ?? undefined}
      data-zt-verb={id}
      {...tooltipAttrs(tooltip)}
      className={cn(color !== null && TINTED(), cls)}
      style={style}
      onClick={(event) => onActivate(event.currentTarget)}
    >
      {children}
    </IconButton>
  );
}

export function PopupColumn({
  row,
  children,
}: {
  row: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="zt:flex zt:flex-col zt:gap-1">
      <div className="zt:relative zt:flex zt:flex-wrap zt:items-center zt:justify-center zt:gap-0.5 zt:self-center">
        {row}
      </div>
      <div className="zt:-mb-1 zt:flex zt:min-h-7 zt:flex-col zt:gap-1 zt:overflow-x-hidden zt:overflow-y-auto zt:pb-1 zt:after:sticky zt:after:-bottom-1 zt:after:-my-1 zt:after:h-1 zt:after:shrink-0 zt:after:bg-background zt:empty:hidden">
        {children}
      </div>
    </div>
  );
}

export type SelectedPopupComment =
  | { kind: "sheet"; sheet: Omit<EditorSheetSlotProps, "app" | "surface"> }
  | {
      kind: "held";
      held: HeldDraft;
      actions: TextDraftActions;
      entry: CommentEntry;
    }
  | {
      kind: "view";
      html: string | null;
      render: CommentRenderer;
      entry?: CommentEntry;
    };

export interface SelectedMarkPopupProps {
  app: App;
  row: MarkPopupRow;
  activate: MarkPopupActivate;
  comment: SelectedPopupComment | null;
  conflict: {
    conflict: Decision;
    block: CardBlock | null;
    actions: ConflictActions;
  } | null;
  tags: MarkPopupTagSectionProps | null;
}

export function SelectedMarkPopup({
  app,
  row,
  activate,
  comment,
  conflict,
  tags,
}: SelectedMarkPopupProps) {
  return (
    <AppContext value={app}>
      <PopupColumn row={<MarkPopupVerbs row={row} activate={activate} />}>
        {comment && (
          <div className="zt-pdf-comment-slot zt:flex zt:h-24 zt:basis-[content] zt:flex-col">
            <div className="zt:flex zt:min-h-0 zt:flex-col zt:overflow-y-auto">
              <PopupCommentBody app={app} comment={comment} />
            </div>
          </div>
        )}
        {conflict && <ConflictPanelSlot surface="popup" {...conflict} />}
        {tags && <MarkPopupTagSection {...tags} />}
      </PopupColumn>
    </AppContext>
  );
}

function PopupCommentBody({
  app,
  comment,
}: {
  app: App;
  comment: SelectedPopupComment;
}) {
  switch (comment.kind) {
    case "sheet":
      return <EditorSheetSlot app={app} surface="popup" {...comment.sheet} />;
    case "held":
      return (
        <HeldDraftSlot
          held={comment.held}
          surface="popup"
          actions={comment.actions}
          entry={comment.entry}
        />
      );
    case "view":
      return (
        <div className={cn(commentFrameClass("popup"), "zt:w-auto zt:min-w-0")}>
          <CommentView
            surface="popup"
            render={comment.render}
            html={comment.html}
            entry={comment.entry}
          />
        </div>
      );
  }
}

export interface Span {
  readonly top: number;
  readonly bottom: number;
}

export interface PopupAnchor extends Point {
  readonly selection?: { readonly clearTop: number; readonly text: Span };
}

export interface MarkPopupDeps {
  parent: HoverParent;
  anchor: PopupAnchor;
  doc: () => Document;
  render: (content: HTMLElement) => ReactNode | undefined;
  onHide?: () => void;
}

const EDGE_GAP = 4;
/** From the anchor to a popover that Obsidian puts above or below it. */
const MARK_GAP = 20;
const MIN_POPUP_HEIGHT = 80;

export function scrollToText(
  text: Span,
  { popup, pages }: { popup: Span; pages: Span },
): number {
  const inView = text.top >= pages.top && text.bottom <= pages.bottom;
  const underPopup = text.top < popup.bottom && text.bottom > popup.top;
  if (inView && !underPopup) return 0;
  const height = pages.bottom - pages.top;
  const mostOfText = Math.min(
    height / 2,
    height - 2 * MARK_GAP - MIN_POPUP_HEIGHT,
  );
  if (mostOfText <= 0) return text.bottom - pages.bottom;
  const shown = Math.min(text.bottom - text.top, mostOfText);
  return text.bottom - (pages.top + MARK_GAP + shown);
}

interface PopupPlace {
  readonly side: "above" | "below";
  readonly edge: number;
  readonly room: number;
}

function widerSide(markBottom: number, free: Span): PopupPlace {
  const above = Math.min(markBottom - MARK_GAP, free.bottom);
  const below = Math.max(markBottom + MARK_GAP, free.top);
  const roomAbove = above - free.top;
  const roomBelow = free.bottom - below;
  return roomAbove > roomBelow
    ? { side: "above", edge: above, room: roomAbove }
    : { side: "below", edge: below, room: roomBelow };
}

function wholeArea({ top, bottom }: Span): PopupPlace {
  return { side: "above", edge: bottom, room: bottom - top };
}

export function placeByMark(
  markBottom: number,
  height: number,
  free: Span,
): PopupPlace {
  const place = widerSide(markBottom, free);
  return place.room < Math.min(height, MIN_POPUP_HEIGHT)
    ? wholeArea(free)
    : place;
}

export function topAroundText(
  { y, selection: { clearTop, text } }: Required<PopupAnchor>,
  height: number,
  free: Span,
): number {
  const lowest = free.bottom - height;
  const below = Math.min(y + MARK_GAP, lowest);
  if (below >= y) return below;
  const highest = Math.min(clearTop - MARK_GAP, free.bottom) - height;
  const above = Math.max(highest, free.top);
  if (above + height <= clearTop) return above;
  const middle = Math.max(free.top, (free.top + lowest) / 2);
  const coversText = middle < text.bottom && middle + height > text.top;
  return coversText && lowest >= text.bottom ? lowest : middle;
}

function pixels(length: string): number {
  const value = Number.parseFloat(length);
  return Number.isNaN(value) ? 0 : value;
}

/** What the keyboard of a phone covers. The window keeps its height under it. */
export function keyboardHeight(doc: Document): number {
  return pixels(
    doc.win
      .getComputedStyle(doc.documentElement)
      .getPropertyValue("--keyboard-height"),
  );
}

export class MarkPopup extends HoverPopover {
  readonly #content: HTMLElement;
  readonly #root: Root;
  readonly #render;
  readonly #doc;
  #anchor: PopupAnchor;
  #dockedAtBottom = false;
  #mounted = true;
  #rendering = false;
  #again = false;
  #resize: ResizeObserver | null = null;
  #resizeWin: Window | null = null;

  constructor({ parent, anchor, doc, render, onHide }: MarkPopupDeps) {
    super(parent, null, 0, anchor);
    this.#anchor = anchor;
    this.#doc = doc;
    this.setIsFocused(true);
    this.hoverEl.addClass(themeHook.pdfMarkPopup);
    this.#render = render;
    this.#content = this.hoverEl.createDiv({
      cls: ["zt-root", ...CONTENT_CLASSES()],
    });
    this.#root = createRoot(this.#content);
    this.register(() => {
      onHide?.();
      this.#resize?.disconnect();
      this.#mounted = false;
      this.#root.unmount();
    });
  }

  open(): void {
    this.showNow();
    this.refresh();
    if (this.#mounted) this.position();
  }

  retarget(anchor: PopupAnchor): void {
    this.#anchor = anchor;
    this.#dockedAtBottom = false;
    this.position();
  }

  dockAtBottom(): void {
    this.#dockedAtBottom = true;
    this.position();
  }

  refresh(): void {
    if (this.#rendering) {
      this.#again = true;
      return;
    }
    this.#rendering = true;
    try {
      do {
        this.#again = false;
        if (!this.#mounted) return;
        const view = this.#render(this.#content);
        if (view !== undefined && this.#mounted) this.#root.render(view);
      } while (this.#again);
    } finally {
      this.#rendering = false;
    }
  }

  protected override homeDocument(): Document {
    return this.#doc();
  }

  override position(): void {
    const { x, y } = this.#anchor;
    // Obsidian lifts the height limit to measure the popover, and that resets
    // each scroll position in it.
    const scrolled = Array.from(this.hoverEl.querySelectorAll("*"))
      .filter((element) => element.scrollTop > 0)
      .map((element) => ({ element, top: element.scrollTop }));
    if (!this.hoverEl.isConnected) {
      this.staticPos = this.#anchor;
      super.position();
    }
    const { offsetWidth } = this.hoverEl;
    const end =
      windowOf(this.hoverEl).innerWidth - this.#inset("right") - EDGE_GAP;
    this.staticPos = {
      x: Math.min(x - offsetWidth / 2, end - offsetWidth),
      y,
    };
    super.position();
    this.#clearCovered();
    for (const { element, top } of scrolled) element.scrollTop = top;
    this.#watchResize();
  }

  /**
   * Obsidian fits a popover to the window: it does not count its native header
   * and bottom bar on a phone, and on iOS it does not count the keyboard.
   */
  get free(): Span {
    const { hoverEl } = this;
    const covered = Math.max(
      this.#inset("bottom"),
      keyboardHeight(hoverEl.doc),
    );
    return {
      top: Math.max(this.#inset("top"), this.#inset("header")) + EDGE_GAP,
      bottom: windowOf(hoverEl).innerHeight - covered - EDGE_GAP,
    };
  }

  #clearCovered(): void {
    const { hoverEl } = this;
    const { x, y, selection } = this.#anchor;
    const { free } = this;
    const place = ({ side, edge, room }: PopupPlace) =>
      hoverEl.setCssProps({
        top: side === "below" ? `${edge}px` : "",
        bottom:
          side === "above" ? `${windowOf(hoverEl).innerHeight - edge}px` : "",
        "max-height": `${room}px`,
      });
    if (this.#dockedAtBottom) {
      place(wholeArea(free));
      return;
    }
    if (selection) {
      const anchor = { x, y, selection };
      const top = topAroundText(anchor, hoverEl.scrollHeight, free);
      place({ side: "below", edge: top, room: free.bottom - top });
      return;
    }
    const { top, bottom } = hoverEl.getBoundingClientRect();
    if (top >= free.top && bottom <= free.bottom) return;
    hoverEl.setCssProps({ "max-height": "" });
    place(placeByMark(y, hoverEl.offsetHeight, free));
  }

  #inset(side: "top" | "right" | "bottom" | "header"): number {
    return pixels(
      windowOf(this.hoverEl)
        .getComputedStyle(this.hoverEl)
        .getPropertyValue(`--zt-mark-popup-inset-${side}`),
    );
  }

  #watchResize(): void {
    const win = windowOf(this.hoverEl);
    if (!this.hoverEl.isConnected || this.#resizeWin === win) return;
    this.#resize?.disconnect();
    this.#resizeWin = win;
    const resize = new win.ResizeObserver(() => {
      if (this.hoverEl.isConnected) this.position();
    });
    resize.observe(this.#content);
    this.#resize = resize;
  }
}
