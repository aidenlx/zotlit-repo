import type { NewAnnotationKey } from "#core/unsent-annotation/new-key.ts";
import type { EditorSheetStatus } from "#obsidian/annot-view/editor-sheet.ts";
import type { EditingCapability } from "#obsidian/annotation-repository/capability.ts";
import type {
  AnnotationRecord,
  AnnotationRepository,
} from "#obsidian/annotation-repository/service.ts";
import type {
  InkPosition,
  TextPosition,
} from "#obsidian/annotation-repository/write.ts";
import { Effect } from "effect";
import type { App } from "obsidian";
import type { ReactNode } from "react";
import { createElement } from "react";

import { registerDomEvent } from "@zotlit/obsidian-kit/disposables.ts";
import { raiseMenu } from "@zotlit/obsidian-kit/menu-events.ts";
import { showMenuAtButton } from "@zotlit/obsidian-kit/menu.ts";
import type { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { Platform } from "@zotlit/obsidian-kit/platform.ts";
import * as toast from "@zotlit/obsidian-kit/toast.ts";
import { watch } from "@zotlit/obsidian-kit/view-atoms.ts";
import type {
  PdfTextStructure,
  PointerMode,
  PointerSelection,
  SelectedText,
  SelectionEnd,
  VisibleRange,
} from "@zotlit/pdf-structure";
import { annotatableText } from "@zotlit/pdf-structure";
import { ANNOTATION_COLORS } from "@zotlit/plugin-kernel/annotation-colors.ts";
import type { EffectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import {
  withLogCategory,
  logLevelEnabled,
} from "@zotlit/plugin-kernel/effect-log.ts";
import { themeHook } from "@zotlit/plugin-kernel/theme-hooks.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type {
  ReaderTextSelection,
  TextSelectionState,
} from "@zotlit/reader-api";

import { inTextEntry, isEditGesture } from "./capability-affordance.ts";
import { annotationColorMenu } from "./color-menu.ts";
import type {
  CreatePopupAction,
  CreatePopupRowInput,
} from "./create-popup.tsx";
import { CreateMarkPopup, createPopupRow } from "./create-popup.tsx";
import type {
  CreationToolbarControl,
  CreationToolbarNodes,
} from "./creation-toolbar.ts";
import {
  removeCreationToolbar,
  renderCreationToolbar,
} from "./creation-toolbar.ts";
import type { PdfPoint, PdfRect } from "./geometry-edit.ts";
import { captureRect } from "./geometry-edit.ts";
import type { Point } from "./hit-test.ts";
import { CLICK_SLOP, distance, TOUCH_SLOP } from "./hit-test.ts";
import { InkStroke } from "./ink-stroke.ts";
import type { MarkPopupHost } from "./mark-popup-host.ts";
import type { PopupAnchor, Span } from "./mark-popup.tsx";
import type {
  BindingWrites,
  CreateFailure,
  CreateWrite,
  PlaceOutcome,
  WriteRun,
} from "./operations.ts";
import {
  afterRun,
  createMark,
  landAfter,
  oneAtATime,
  placeSelection,
  queued,
  settledOf,
} from "./operations.ts";
import type { ReaderSurface } from "./reader-surface-model.ts";
import {
  current,
  modify,
  recordColorUse,
  setToolColor,
  update,
} from "./reader-surface-model.ts";
import type {
  AnchorAt,
  Floating,
  HighlightDraft,
  PendingStroke,
  ReaderSurfaceState,
  TextDraft,
  UnsavedDraft,
} from "./reader-surface-state.ts";
import {
  adjustSelection,
  appendPendingStroke,
  arm,
  beginCapture,
  cancelCapture,
  captureSelection,
  clearFloating,
  draftRefused,
  draftSaved,
  dropPendingStroke,
  endCapture,
  escapeDraft,
  finishTextDraft,
  hasWords,
  leaveAll,
  moveCapture,
  openTextDraft,
  pressTool,
  refitTextDraft,
  saveWaiting,
  selectCapture,
  selectCreateRowInput,
  setCommenting,
  selectTextDraft,
  settlePendingStroke,
  settleTextDraft,
  takeSaves,
  textDraftPosition,
  toggleMarks,
  typeComment,
} from "./reader-surface-state.ts";
import type { OverlayPageView } from "./render.ts";
import { interfaceFont } from "./render.ts";
import type { SelectionPage } from "./selection-capture.ts";
import {
  applyTransform,
  edgeGlyph,
  layerPosition,
  pagePointOf,
  selectionDistance,
  selectionPagesOf,
  SHOWN_TOLERANCE,
  textLayerOf,
} from "./selection-capture.ts";
import type { SelectOptions } from "./selection.ts";
import {
  addInkWidths,
  addTextFontSizes,
  colorMenu,
  anchorInView,
  pageContentBox,
  pdfPointAt,
  selectionCollapsed,
  capturePress,
  releaseCapture,
} from "./surface.ts";
import type {
  ClickTool,
  MarkTool,
  SelectionTool,
  ToolColorStore,
} from "./tools.ts";
import {
  MARK_TOOLS,
  gestureOf,
  isClickTool,
  isSelectionTool,
} from "./tools.ts";

import {
  capabilityBlock,
  fieldEditorControls,
  editingLive,
  textFieldWording,
} from "#obsidian/annot-view/card-controls.ts";
import { blockedReason } from "#obsidian/annotation-repository/write.ts";

const NOTE_SIZE = 22;

/** How long a selection made from the keyboard rests before it is placed. */
const REST_DELAY = 250;

interface Press {
  readonly pointerId: number;
  readonly at: SelectionEnd | null;
  readonly client: Point;
  readonly mode: PointerMode;
  readonly extend: boolean;
  readonly onSelection: boolean;
  readonly onDraft: boolean;
}

interface ReadSelection {
  readonly selection: Selection;
  readonly range: Range;
  readonly pages: SelectionPage[];
  readonly text: string;
  readonly backward: boolean;
}

interface HeldEnds {
  readonly anchorNode: Node | null;
  readonly anchorOffset: number;
  readonly focusNode: Node | null;
  readonly focusOffset: number;
}

const modeOf = (detail: number): PointerMode =>
  detail === 2 ? "words" : detail >= 3 ? "lines" : "chars";

/**
 * Room under an anchor for the create popup, in CSS pixels: Obsidian sets a
 * popover 20 px under its point, and the popup's row of verbs stands 34 px
 * tall. With less room up to the window's bottom, Obsidian turns the popup
 * above the point, over the text, and back under it at the next scroll.
 */
export const POPUP_ROOM = 64;

/** A plain press released where it went down: it selected nothing itself. */
const stillPress = ({ client, mode, extend }: Press, release: Point) =>
  mode === "chars" &&
  !extend &&
  Math.hypot(release.x - client.x, release.y - client.y) < 1;

let inkGroupSerial = 0;

function nextInkGroup(): string {
  inkGroupSerial += 1;
  return `ink-${inkGroupSerial}`;
}

const SELECTION_HANDLE_ROOM_PX = 44;

interface ClickPress {
  pointerId: number;
  tool: ClickTool;
  pageIndex: number;
  at: PdfPoint;
  client: Point;
}

export interface ReaderPage {
  pageIndex: number;
  view: OverlayPageView;
}

export type AnnotationCreates = Pick<
  AnnotationRepository["Service"],
  "createAnnotation" | "hold"
>;

export interface CreationGestures {
  press: (event: PointerEvent) => void;
  clicked: (event: MouseEvent) => void;
  settle: (event?: PointerEvent) => void;
  changed: () => void;
  key: (event: KeyboardEvent) => void;
  grab: (event: PointerEvent, options: { onMark: () => boolean }) => void;
  move: (event: PointerEvent) => void;
  release: (event: PointerEvent) => void;
  cancel: (event: PointerEvent) => void;
  readonly capturing: boolean;
  readonly drawing: boolean;
}

interface MarkDraft {
  type: MarkTool;
  color: string;
  comment: string;
  text: string;
  position:
    | {
        pageIndex: number;
        rects: SelectedText["rects"];
        nextPageRects?: SelectedText["rects"];
      }
    | InkPosition
    | (TextPosition & { rects: SelectedText["rects"] });
}

interface CreateOptions extends Pick<SelectOptions, "commenting"> {
  structure?: PdfTextStructure | null;
  group?: string;
  key?: NewAnnotationKey;
  background?: boolean;
  uninterruptible?: boolean;
  settle?: (annotationKey: string | null) => void;
}

const CREATE_EFFECTS: Record<
  MarkTool,
  { foreground: boolean; disarm: boolean }
> = {
  highlight: { foreground: true, disarm: false },
  underline: { foreground: true, disarm: false },
  note: { foreground: true, disarm: true },
  text: { foreground: true, disarm: false },
  image: { foreground: true, disarm: true },
  ink: { foreground: false, disarm: false },
};

const isForeground = (
  type: MarkTool,
  { background = false }: Pick<CreateOptions, "background">,
): boolean => CREATE_EFFECTS[type].foreground && !background;

export interface UncreatedMark extends CreateFailure {
  readonly kept: boolean;
}

export interface MarkCreationDeps {
  app: App;
  containerEl: HTMLElement;
  popup: Pick<MarkPopupHost, "contains">;
  attachmentKey: string;
  pages: () => readonly ReaderPage[];
  records: () => readonly AnnotationRecord[];
  structure: () => PdfTextStructure | null;
  repaint: () => void;
  reveal: (
    annotationKey: string,
    options?: Pick<SelectOptions, "commenting">,
  ) => void;
  commentClosed: (annotationKey: string) => void;
  reportBlockedGesture: () => void;
  reportCreateFailure: (failure: UncreatedMark) => void;
  keepUnsaved: (drafts: readonly UnsavedDraft[]) => void;
  notifier: Pick<Notifier["Service"], "show">;
  /** The element that scrolls the pages: a press inside it may start a text selection. */
  pagesEl: () => HTMLElement | null;
  /** The page the reader shows now. */
  currentPage: () => number | null;
  renderCapability: (slot: HTMLElement) => void;
  focusReader: () => void;
  colors: ToolColorStore;
  surface: ReaderSurface;
  readerSelection: ReaderTextSelection | null;
  annotations: AnnotationCreates;
  bridge: Pick<EffectBridge, "runSync" | "runPromiseExit" | "runAndForget">;
  writes: BindingWrites;
  newKey: () => NewAnnotationKey;
  now: () => Temporal.Instant;
}

export class MarkCreation implements CreationGestures, Disposable {
  readonly #deps;
  readonly #surfaces = new DisposableStack();
  #foregroundCreate: WriteRun | null = null;
  #settling: WriteRun | null = null;
  #gesture = 0;
  #press: Press | null = null;
  #resting: number | null = null;
  #held: HeldEnds | null = null;
  #draftStructure: PdfTextStructure | null = null;
  #clickPress: ClickPress | null = null;
  #capturing: { pointerId: number; page: ReaderPage } | null = null;
  #stroke: InkStroke | null = null;
  #pinching: number | null = null;
  readonly #inking = oneAtATime();
  #strokeSerial = 0;
  #inkGroup: string | null = null;
  #closed = false;

  constructor(deps: MarkCreationDeps) {
    this.#deps = deps;
    this.#surfaces.defer(
      watch(deps.surface.registry, deps.surface.model.unsaved, () => {
        for (const draft of modify(deps.surface, takeSaves)) this.#save(draft);
      }),
    );
    this.#surfaces.defer(
      watch(deps.surface.registry, deps.surface.model.armed, (armed) => {
        if (armed !== "ink") this.#discardStroke();
        this.#dropClickPress();
        if (armed !== null) this.finishDraft();
      }),
    );
    if (Platform.isMobile)
      this.#surfaces.use(
        registerDomEvent(deps.containerEl.doc, "visibilitychange", () =>
          this.#saveHidden(),
        ),
      );
    const { readerSelection } = deps;
    if (readerSelection) {
      this.#surfaces.defer(readerSelection.hideBar());
      this.#surfaces.defer(
        readerSelection.subscribe((selected) => this.#readerSelected(selected)),
      );
    }
  }

  get settled(): Promise<void> {
    return settledOf(this.#deps.bridge, this.#settling);
  }

  offerSelected(): void {
    const { readerSelection } = this.#deps;
    if (readerSelection) this.#readerSelected(readerSelection.get());
  }

  mountToolbar(slot: HTMLElement): CreationToolbarNodes {
    this.#surfaces.defer(() => removeCreationToolbar(slot));
    const { registry, model } = this.#deps.surface;
    const draw = (controls: readonly CreationToolbarControl[]) =>
      renderCreationToolbar(slot, controls, (id, node) =>
        this.#toolbarActivate(id, node),
      );
    const nodes = draw(registry.get(model.toolbar));
    this.#surfaces.use(
      registerDomEvent(nodes.root, "mousedown", (event) => {
        event.preventDefault();
        this.#deps.focusReader();
      }),
    );
    this.#surfaces.defer(watch(registry, model.toolbar, draw));
    this.#deps.renderCapability(nodes.capabilitySlot);
    return nodes;
  }

  press(event: PointerEvent): void {
    this.#gesture++;
    if (this.#capturing && event.pointerId !== this.#capturing.pointerId)
      this.#cancelCapture();
    this.#pinching = null;
    if (this.#stroke && event.pointerId !== this.#stroke.pointerId) {
      this.#pinching = event.pointerId;
      this.#discardStroke();
    }
    if (this.#clickPress && event.pointerId !== this.#clickPress.pointerId) {
      this.#pinching = event.pointerId;
      this.#dropClickPress();
    }
    const inPopup = this.#deps.popup.contains(event.target as Node);
    const onDraft = this.#floating().kind === "create";
    if (!inPopup && !this.#deps.readerSelection) this.#leaveDraft();
    if (
      !(event.target as Element | null)?.closest?.(`.${themeHook.pdfTextDraft}`)
    )
      this.finishDraft();
    this.#stopResting();
    const client = { x: event.clientX, y: event.clientY };
    if (inPopup || !this.#inPages(event.target as Node | null, client)) {
      this.#press = null;
      return;
    }
    const page = this.#readerPageUnder(client);
    this.#press = {
      pointerId: event.pointerId,
      at: page && pagePointOf(page, client),
      client,
      mode: "chars",
      extend: event.shiftKey,
      onSelection: (this.#deps.readerSelection?.get() ?? null) !== null,
      onDraft,
    };
  }

  /**
   * Takes the click count of the press: Chromium gives it to `mousedown`
   * only, and `pointerdown` always says 0.
   */
  clicked(event: MouseEvent): void {
    const press = this.#press;
    if (!press || press.extend) return;
    this.#press = { ...press, mode: modeOf(event.detail) };
  }

  settle(event?: PointerEvent): void {
    const press = this.#press;
    this.#press = null;
    if (!press) return;
    const release = event ? { x: event.clientX, y: event.clientY } : null;
    const isUnreportedTap =
      release &&
      press.onDraft &&
      !press.onSelection &&
      this.#deps.readerSelection?.get() === null &&
      distance(press.client, release) < TOUCH_SLOP;
    if (isUnreportedTap) this.#leaveDraft();
    this.#place((read) => this.#pointerOf(read, press, release));
  }

  changed(): void {
    if (this.#deps.readerSelection) return;
    const floating = this.#floating();
    if (
      floating.kind === "create" &&
      !floating.commenting &&
      floating.step !== "saving" &&
      selectionCollapsed(this.#deps.containerEl)
    )
      this.#leaveDraft();
    this.#restLater();
  }

  /** Selects the text of the page the reader shows, and nothing around it. */
  selectPage(): boolean {
    const pages = this.#deps.pages();
    const pageIndex = this.#deps.currentPage();
    const pagesEl = this.#deps.pagesEl()?.getBoundingClientRect();
    const page =
      pages.find((one) => one.pageIndex === pageIndex) ??
      (pagesEl &&
        this.#readerPageUnder({
          x: (pagesEl.left + pagesEl.right) / 2,
          y: (pagesEl.top + pagesEl.bottom) / 2,
        }));
    const layer = page && textLayerOf(page.view);
    if (!layer) {
      this.#notify(m.pdf_selection_page_loading());
      return true;
    }
    const selection = this.#deps.containerEl.win.getSelection();
    if (!layer.textContent?.trim() || !selection) {
      this.#notify(m.pdf_selection_no_text());
      return true;
    }
    this.#stopResting();
    this.#leaveDraft();
    const range = layer.doc.createRange();
    range.selectNodeContents(layer);
    selection.removeAllRanges();
    selection.addRange(range);
    this.#place((read) => this.#pointerOf(read, null, null));
    return true;
  }

  key(event: KeyboardEvent): void {
    if (inTextEntry(event.target)) return;
    if (!isEditGesture(event)) return;
    const key = event.key.toLowerCase();
    const tool: SelectionTool | null =
      key === "h" ? "highlight" : key === "u" ? "underline" : null;
    const swatch = ANNOTATION_COLORS[Number(key) - 1];
    const waiting = this.#floating().kind === "create";

    const live = editingLive(this.#capability());
    if (tool !== null) {
      event.preventDefault();
      if (waiting) this.#pressTool(tool);
      else if (live) this.#arm(this.#state().armed === tool ? null : tool);
      return;
    }
    if (swatch !== undefined) {
      event.preventDefault();
      const { armed } = this.#state();
      if (waiting) this.#pressTool(undefined, swatch);
      else if (live) this.#setColor(armed ?? "highlight", swatch);
      return;
    }
    if (key !== "c" || !waiting) return;
    event.preventDefault();
    this.#showField(true);
  }

  unanchored({ wasOpen }: { wasOpen: boolean }): void {
    const floating = this.#floating();
    if (floating.kind !== "create") return;
    if (!hasWords(floating)) {
      if (!this.#deps.readerSelection) this.#leaveDraft();
      return;
    }
    if (!wasOpen) return;
    this.#leaveDraft();
    this.#wordsLeft(floating);
  }

  grab(event: PointerEvent, { onMark }: { onMark: () => boolean }): void {
    const pinching = this.#pinching === event.pointerId;
    this.#pinching = null;
    if (event.button !== 0) return;
    const { armed } = this.#state();
    const gesture = gestureOf(armed);
    if (gesture === "stroke") {
      if (!pinching) this.#beginStroke(event);
      return;
    }
    if (gesture !== "click" && gesture !== "rectangle") return;
    if (pinching || this.#capturing || this.#foregroundCreate || onMark())
      return;
    const client = { x: event.clientX, y: event.clientY };
    const page = this.#pressedPage(event);
    if (!page || this.#inSelection(client)) return;
    if (!editingLive(this.#capability())) {
      this.#deps.reportBlockedGesture();
      return;
    }
    event.preventDefault();
    this.#collapse();
    capturePress(this.#deps.pagesEl(), event);
    if (isClickTool(armed)) {
      this.#holdClick({
        pointerId: event.pointerId,
        tool: armed,
        pageIndex: page.pageIndex,
        at: pdfPointAt(page.view, client),
        client,
      });
      return;
    }
    this.#capturing = { pointerId: event.pointerId, page };
    update(
      this.#deps.surface,
      beginCapture({
        pageIndex: page.pageIndex,
        from: pdfPointAt(page.view, client),
      }),
    );
  }

  move(event: PointerEvent): void {
    if (this.#stroke) {
      if (event.pointerId === this.#stroke.pointerId) this.#stroke.move(event);
      return;
    }
    const capturing = this.#capturing;
    const capture = selectCapture(this.#state());
    if (!capturing || event.pointerId !== capturing.pointerId || !capture)
      return;
    const { view } = capturing.page;
    update(
      this.#deps.surface,
      moveCapture(
        captureRect({
          from: capture.from,
          to: pdfPointAt(capturing.page.view, {
            x: event.clientX,
            y: event.clientY,
          }),
          viewBox: view.viewport.viewBox,
        }),
      ),
    );
  }

  release(event: PointerEvent): void {
    if (this.#stroke) {
      if (event.pointerId === this.#stroke.pointerId) this.#releaseStroke();
      return;
    }
    const click = this.#clickPress;
    if (click && event.pointerId === click.pointerId) {
      this.#holdClick(releaseCapture(this.#deps.pagesEl(), click));
      const travel = distance(click.client, {
        x: event.clientX,
        y: event.clientY,
      });
      const slop = event.pointerType === "touch" ? TOUCH_SLOP : CLICK_SLOP;
      if (travel >= slop) return;
      if (click.tool === "note") this.#createNote(click.pageIndex, click.at);
      else this.#openDraft(click.pageIndex, click.at);
      return;
    }
    const capturing = this.#capturing;
    if (!capturing || event.pointerId !== capturing.pointerId) return;
    this.#capturing = releaseCapture(this.#deps.pagesEl(), this.#capturing);
    const rect = modify(this.#deps.surface, endCapture);
    if (!rect) return;
    this.#createImage(capturing.page.pageIndex, rect);
  }

  cancel(event: PointerEvent): void {
    // A long touch that selects text can end in `pointercancel`: the
    // selection it left is placed once it rests.
    if (
      event.type === "pointercancel" &&
      event.pointerId === this.#press?.pointerId
    ) {
      this.#press = null;
      this.#restLater();
    }
    if (event.pointerId === this.#clickPress?.pointerId) this.#dropClickPress();
    if (event.pointerId === this.#capturing?.pointerId) this.#cancelCapture();
    if (event.pointerId === this.#stroke?.pointerId) this.#discardStroke();
  }

  get capturing(): boolean {
    return this.drawing || this.#clickPress !== null;
  }

  get drawing(): boolean {
    return this.#capturing !== null || this.#stroke !== null;
  }

  [Symbol.dispose](): void {
    this.#closed = true;
    this.#gesture++;
    this.#stopResting();
    this.finishDraft();
    this.#dropClickPress();
    this.#cancelCapture();
    this.#discardStroke();
    const left = modify(this.#deps.surface, leaveAll);
    if (left.some(({ kind }) => kind === "create")) this.#reportBlocked();
    this.#deps.keepUnsaved(left);
    this.#surfaces.dispose();
  }

  #arm(tool: MarkTool | null): void {
    update(this.#deps.surface, arm(tool));
  }

  #setColor(tool: MarkTool, color: string): void {
    setToolColor(this.#deps.surface, this.#deps.colors, { tool, color });
  }

  #state(): ReaderSurfaceState {
    return current(this.#deps.surface);
  }

  #floating(): Floating {
    return this.#state().floating;
  }

  escape(): boolean {
    return this.#stepBack();
  }

  #stepBack(): boolean {
    if (this.#stroke) {
      this.#discardStroke();
      return true;
    }
    const floating = this.#floating();
    if (floating.kind === "text-draft" && floating.step === "typing") {
      this.finishDraft();
      return true;
    }
    if (floating.kind === "capture" && floating.phase !== "saving") {
      this.#cancelCapture();
      return true;
    }
    if (floating.kind === "create") {
      this.#escapeDraft();
      return true;
    }
    if (this.#state().armed === null) return false;
    this.#arm(null);
    return true;
  }

  #toolbarActivate(id: string, node: HTMLElement): void {
    if (id === "visibility") {
      update(this.#deps.surface, toggleMarks);
      this.#deps.repaint();
      return;
    }
    const tool = MARK_TOOLS.find(
      (candidate) => id === candidate || id === `${candidate}-color`,
    );
    if (!tool) return;
    if (id === tool) this.#arm(this.#state().armed === tool ? null : tool);
    else this.#openColorMenu(tool, node);
  }

  #openColorMenu(tool: MarkTool, node: HTMLElement): void {
    const { colors } = this.#deps;
    const menu = colorMenu(colors.current()[tool], (hex) =>
      this.#setColor(tool, hex),
    );
    if (tool === "ink")
      addInkWidths(menu, colors.inkWidth(), (width) =>
        colors.setInkWidth(width),
      );
    if (tool === "text")
      addTextFontSizes(menu, colors.textFontSize(), (size) =>
        colors.setTextFontSize(size),
      );
    raiseMenu(menu, {
      workspace: this.#deps.app.workspace,
      event: annotationColorMenu,
      info: {
        source: "pdf-tool",
        tool,
      },
    });
    showMenuAtButton(menu, node, "end");
  }

  popupView(): ReactNode | undefined {
    const input = selectCreateRowInput(this.#state());
    const floating = this.#floating();
    if (!input || floating.kind !== "create") return undefined;
    const commit = (): void => this.#pressTool();
    return createElement(CreateMarkPopup, {
      app: this.#deps.app,
      controls: createPopupRow(input),
      activate: (action) => this.#activate(action),
      sheet: input.commenting
        ? {
            field: textFieldWording("comment"),
            value: floating.comment,
            onChange: (text) => update(this.#deps.surface, typeComment(text)),
            status: sheetStatus(input, floating.step === "saving"),
            onSubmit: commit,
            commit: {
              label:
                floating.tool === "underline"
                  ? m.pdf_toolbar_underline()
                  : m.pdf_toolbar_highlight(),
              run: commit,
            },
            onCancel: () => {
              this.#escapeDraft();
              this.#deps.focusReader();
            },
          }
        : null,
    });
  }

  #activate(action: CreatePopupAction): void {
    const floating = this.#floating();
    if (floating.kind !== "create") return;
    switch (action.kind) {
      case "tool":
        this.#pressTool(action.tool);
        return;
      case "color":
        this.#setColor(floating.tool, action.color);
        this.#pressTool(undefined, action.color);
        return;
      case "comment":
        this.#showField(!floating.commenting);
        return;
      case "copy": {
        const { text } = floating.captured;
        void toast.promise(navigator.clipboard.writeText(text), {
          success: m.annot_view_copied_text(),
          error: m.annot_view_copy_failed(),
        });
        return;
      }
    }
  }

  #pressTool(tool?: SelectionTool, color?: string): void {
    this.#stopResting();
    update(this.#deps.surface, pressTool(tool, color));
  }

  #showField(shown: boolean): void {
    const floating = this.#floating();
    if (floating.kind !== "create") return;
    if (shown) this.#preloadForSave(floating.captured.pageIndex);
    update(this.#deps.surface, setCommenting(shown));
  }

  #save(draft: UnsavedDraft): void {
    if (draft.kind === "text-draft") this.#saveText(draft, true);
    else this.#saveHighlight(draft);
  }

  #refuse(draft: UnsavedDraft): void {
    if (!this.#closed) update(this.#deps.surface, draftRefused(draft));
    else if (hasWords(draft)) this.#deps.keepUnsaved([draft]);
  }

  #withSentKey<Draft extends UnsavedDraft>(draft: Draft): Draft {
    return { ...draft, sentKey: draft.sentKey ?? this.#deps.newKey() };
  }

  #saveHighlight(written: HighlightDraft): void {
    const { surface } = this.#deps;
    const draft = this.#withSentKey(written);
    const run = this.#create(
      {
        type: draft.tool,
        color: draft.color,
        comment: draft.comment,
        ...selectionDraft(draft.captured),
      },
      {
        structure: hasWords(draft) ? this.#draftStructure : null,
        background: true,
        uninterruptible: true,
        key: draft.sentKey,
        settle: (key) => {
          if (key === null) {
            this.#refuse(draft);
            return;
          }
          const commenting = draft.commenting && this.#appHidden;
          if (modify(surface, draftSaved(draft))) {
            this.#deps.reveal(key, { commenting });
            this.#collapse();
          }
          if (hasWords(draft) && !commenting) this.#deps.commentClosed(key);
        },
      },
    );
    if (!run) this.#refuse(draft);
  }

  get #appHidden(): boolean {
    return this.#deps.containerEl.doc.hidden;
  }

  /** The system can end a hidden app of a phone at any time, with no event. */
  #saveHidden(): void {
    if (this.#appHidden) this.#saveDrafts();
  }

  saveAtQuit(): void {
    this.resumeDraft();
    this.#saveDrafts();
  }

  #saveDrafts(): void {
    if (!editingLive(this.#capability())) return;
    const floating = this.#floating();
    if (floating.kind === "create" && hasWords(floating)) this.#pressTool();
    if (floating.kind === "text-draft" && floating.text.trim() !== "")
      this.finishDraft();
    update(this.#deps.surface, saveWaiting);
  }

  #createNote(pageIndex: number, [x, y]: PdfPoint): void {
    if (!editingLive(this.#capability())) {
      this.#deps.reportBlockedGesture();
      return;
    }
    const half = NOTE_SIZE / 2;
    this.#create(
      {
        type: "note",
        color: this.#state().colors.note,
        comment: "",
        text: "",
        position: {
          pageIndex,
          rects: [[x - half, y - half, x + half, y + half]],
        },
      },
      { commenting: true },
    );
  }

  #openDraft(pageIndex: number, at: PdfPoint): void {
    if (!editingLive(this.#capability())) {
      this.#deps.reportBlockedGesture();
      return;
    }
    update(
      this.#deps.surface,
      openTextDraft({
        pageIndex,
        at,
        fontSize: this.#deps.colors.textFontSize(),
        color: this.#state().colors.text,
      }),
    );
    if (logLevelEnabled("debug"))
      this.#deps.bridge.runSync(
        Effect.logDebug("A Text Draft was opened").pipe(
          Effect.annotateLogs({ pageIndex }),
          withLogCategory("pdf-annotation-editor"),
        ),
      );
    this.#preloadForSave(pageIndex);
  }

  #preloadForSave(pageIndex: number): void {
    const structure = this.#deps.structure();
    this.#draftStructure = structure;
    void structure?.page(pageIndex).catch(() => undefined);
    void structure?.pageLabels().catch(() => undefined);
  }

  typeDraft(text: string): void {
    const draft = selectTextDraft(this.#state());
    const page = this.#deps
      .pages()
      .find(({ pageIndex }) => pageIndex === draft?.pageIndex);
    if (!page) return;
    update(
      this.#deps.surface,
      refitTextDraft(text, {
        measure: interfaceFont(this.#deps.containerEl.win).measure,
        pageBox: page.view.viewport.viewBox,
      }),
    );
  }

  resumeDraft(): void {
    const draft = selectTextDraft(this.#state());
    if (draft?.step !== "refused") return;
    this.#preloadForSave(draft.pageIndex);
    this.typeDraft(draft.text);
  }

  finishDraft(): void {
    if (selectTextDraft(this.#state())?.step !== "typing") return;
    const draft = modify(this.#deps.surface, finishTextDraft);
    if (logLevelEnabled("debug"))
      this.#deps.bridge.runSync(
        Effect.logDebug("A Text Draft was finished").pipe(
          Effect.annotateLogs({ committed: draft !== null }),
          withLogCategory("pdf-annotation-editor"),
        ),
      );
    if (draft) this.#saveText(draft);
  }

  #saveText(typed: TextDraft, background = false): void {
    const surface = this.#deps.surface;
    const draft = this.#withSentKey(typed);
    if (!editingLive(this.#capability())) {
      this.#refuse(draft);
      this.#reportBlocked();
      return;
    }
    const run = this.#create(
      {
        type: "text",
        color: draft.color,
        comment: draft.text,
        text: "",
        position: textDraftPosition(draft),
      },
      {
        structure: this.#draftStructure,
        background,
        uninterruptible: true,
        key: draft.sentKey,
        settle: (key) => {
          if (key === null) this.#refuse(draft);
          else update(surface, settleTextDraft(key));
        },
      },
    );
    if (!run) this.#refuse(draft);
  }

  #createImage(pageIndex: number, rect: PdfRect): void {
    if (!editingLive(this.#capability())) {
      update(this.#deps.surface, cancelCapture);
      this.#deps.reportBlockedGesture();
      return;
    }
    this.#create({
      type: "image",
      color: this.#state().colors.image,
      comment: "",
      text: "",
      position: { pageIndex, rects: [rect] },
    });
  }

  #create(draft: MarkDraft, options: CreateOptions = {}): WriteRun | null {
    const write = this.#createWrite(draft, options);
    if (!write) return null;
    const run = this.#deps.writes(write);
    if (isForeground(draft.type, options)) this.#foregroundCreate = run;
    return run;
  }

  #createWrite(
    { type, color, comment, text, position }: MarkDraft,
    {
      structure: given,
      group,
      key,
      background,
      uninterruptible,
      settle,
      ...reveal
    }: CreateOptions = {},
  ): CreateWrite | null {
    const structure = given ?? this.#deps.structure();
    const kept = comment.trim() !== "";
    if (!editingLive(this.#capability())) return null;
    if (!structure) {
      update(this.#deps.surface, cancelCapture);
      this.#deps.bridge.runSync(
        Effect.logWarning(
          "No text structure stands for this PDF; nothing was created",
        ).pipe(withLogCategory("pdf-annotation-editor")),
      );
      this.#reportNotCreated(m.pdf_create_reason_no_document(), kept);
      return null;
    }
    const { disarm } = CREATE_EFFECTS[type];
    const foreground = isForeground(type, { background });
    const surface = this.#deps.surface;
    const begun = this.#gesture;
    return createMark(
      this.#deps.annotations,
      {
        attachmentKey: this.#deps.attachmentKey,
        structure,
        draft: { type, color, comment, text, position },
        previous: previousAnnotations(this.#deps.records()),
        group,
        key,
        uninterruptible,
      },
      {
        created: (annotationKey) => {
          recordColorUse(surface, this.#deps.colors, color);
          if (foreground && this.#gesture === begun)
            this.#deps.reveal(annotationKey, reveal);
          if (disarm) this.#arm(null);
        },
        failed: (failure) =>
          this.#deps.reportCreateFailure({ ...failure, kept }),
        end: (annotationKey) => {
          if (foreground) {
            this.#foregroundCreate = null;
            update(surface, cancelCapture);
            if (annotationKey !== null && this.#gesture === begun)
              this.#collapse();
          }
          settle?.(annotationKey);
        },
        now: () => this.#deps.now(),
      },
    );
  }

  #beginStroke(event: PointerEvent): void {
    if (this.#stroke) return;
    const client = { x: event.clientX, y: event.clientY };
    const page = this.#pressedPage(event);
    if (!page) return;
    if (!editingLive(this.#capability())) {
      this.#deps.reportBlockedGesture();
      return;
    }
    event.preventDefault();
    this.#collapse();
    capturePress(this.#deps.pagesEl(), event);
    const width = this.#deps.colors.inkWidth();
    const color = this.#state().colors.ink;
    const group = nextInkGroup();
    this.#inkGroup = group;
    this.#stroke = new InkStroke({
      pointerId: event.pointerId,
      page,
      at: client,
      width,
      color,
      surface: this.#deps.surface,
      win: this.#deps.containerEl.win,
      onSplit: (path) =>
        this.#queueStroke(
          { pageIndex: page.pageIndex, width, color },
          { path, reason: "split", group },
        ),
    });
    if (logLevelEnabled("trace"))
      this.#deps.bridge.runSync(
        Effect.logTrace("An ink stroke began").pipe(
          Effect.annotateLogs({ pageIndex: page.pageIndex }),
          withLogCategory("pdf-annotation-editor"),
        ),
      );
  }

  #releaseStroke(): void {
    const stroke = this.#stroke;
    if (!stroke) return;
    this.#stroke = null;
    const group = this.#inkGroup ?? undefined;
    this.#inkGroup = null;
    releaseCapture(this.#deps.pagesEl(), stroke);
    this.#queueStroke(
      {
        pageIndex: stroke.page.pageIndex,
        width: stroke.width,
        color: stroke.color,
      },
      { path: stroke.finish(), reason: "release", group },
    );
  }

  #queueStroke(
    stroke: Pick<PendingStroke, "pageIndex" | "width" | "color">,
    {
      path,
      reason,
      group,
    }: { path: number[]; reason: "release" | "split"; group?: string },
  ): void {
    if (!editingLive(this.#capability())) {
      this.#deps.reportBlockedGesture();
      return;
    }
    const pending: PendingStroke = {
      ...stroke,
      id: ++this.#strokeSerial,
      paths: [path],
    };
    update(this.#deps.surface, appendPendingStroke(pending));
    if (logLevelEnabled("debug"))
      this.#deps.bridge.runSync(
        Effect.logDebug("An ink stroke was finished").pipe(
          Effect.annotateLogs({
            reason,
            pageIndex: pending.pageIndex,
            points: path.length / 2,
          }),
          withLogCategory("pdf-annotation-editor"),
        ),
      );
    this.#deps.writes(
      queued(this.#inking, () => this.#createInk(pending, group)),
    );
  }

  #createInk(
    pending: PendingStroke,
    group: string | undefined,
  ): CreateWrite | null {
    const { id, pageIndex, width, color, paths } = pending;
    const settle = (key: string | null) => {
      if (key === null) update(this.#deps.surface, dropPendingStroke(id));
      else update(this.#deps.surface, settlePendingStroke({ id, key }));
    };
    if (!editingLive(this.#capability())) {
      this.#deps.reportBlockedGesture();
      settle(null);
      return null;
    }
    const write = this.#createWrite(
      {
        type: "ink",
        color,
        comment: "",
        text: "",
        position: { pageIndex, width, paths },
      },
      { group, settle },
    );
    if (write === null) settle(null);
    return write;
  }

  #discardStroke(): void {
    const stroke = this.#stroke;
    if (!stroke) return;
    this.#stroke = null;
    this.#inkGroup = null;
    releaseCapture(this.#deps.pagesEl(), stroke);
    stroke[Symbol.dispose]();
    if (logLevelEnabled("debug"))
      this.#deps.bridge.runSync(
        Effect.logDebug("An ink stroke was discarded").pipe(
          withLogCategory("pdf-annotation-editor"),
        ),
      );
  }

  #dropClickPress(): void {
    this.#holdClick(releaseCapture(this.#deps.pagesEl(), this.#clickPress));
  }

  #holdClick(press: ClickPress | null): void {
    this.#clickPress = press;
    this.#deps.containerEl.toggleAttribute("data-zt-clicking", press !== null);
  }

  #cancelCapture(): void {
    this.#capturing = releaseCapture(this.#deps.pagesEl(), this.#capturing);
    if (selectCapture(this.#state())?.phase !== "saving")
      update(this.#deps.surface, cancelCapture);
  }

  #inSelection({ x, y }: Point): boolean {
    const selection = this.#deps.containerEl.win.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0)
      return false;
    return [...selection.getRangeAt(0).getClientRects()].some(
      (box) =>
        x >= box.left && x <= box.right && y >= box.top && y <= box.bottom,
    );
  }

  #leaveDraft(): void {
    if (this.#floating().kind === "create")
      update(this.#deps.surface, clearFloating);
  }

  #escapeDraft(): void {
    const floating = this.#floating();
    if (floating.kind !== "create") return;
    update(this.#deps.surface, escapeDraft);
    if (hasWords(floating)) this.#wordsLeft(floating);
    else if (!floating.commenting) this.#deps.readerSelection?.clear();
  }

  #wordsLeft(draft: HighlightDraft): void {
    if (this.#floating() === draft) this.#reportBlocked();
    if (this.#floating().kind === "none") this.#collapse();
  }

  #reportBlocked(): void {
    this.#reportNotCreated(
      blockedReason(this.#capability(), this.#deps.now()),
      true,
    );
  }

  #reportNotCreated(reason: string, kept: boolean): void {
    this.#deps.reportCreateFailure({ reason, mayHaveArrived: false, kept });
  }

  #collapse(): void {
    this.#deps.containerEl.win.getSelection()?.removeAllRanges();
    this.#deps.readerSelection?.clear();
  }

  #capability(): EditingCapability {
    return this.#state().capability;
  }

  #readSelection(): ReadSelection | null {
    const selection = this.#deps.containerEl.win.getSelection();
    if (!selection || selection.rangeCount !== 1 || selection.isCollapsed) {
      return null;
    }
    const text = selection.toString();
    // A double click on a space selects it: nothing to annotate, nothing to say.
    if (!/\S/u.test(text)) return null;
    const range = selection.getRangeAt(0);
    const pages = selectionPagesOf(range, this.#deps.pages());
    if (pages.length === 0) {
      if (this.#deps.pages().some(({ view }) => range.intersectsNode(view.div)))
        this.#notify(m.pdf_selection_unplaced());
      return null;
    }
    const backward =
      selection.anchorNode !== range.startContainer ||
      selection.anchorOffset !== range.startOffset;
    return { selection, range, pages, text, backward };
  }

  #place(pointerOf: (read: ReadSelection) => PointerSelection | undefined) {
    const read = this.#readSelection();
    if (!read) return;
    const gesture = ++this.#gesture;
    this.#hold(read.selection);
    const structure = this.#deps.structure();
    if (!structure) {
      this.#notify(m.pdf_selection_no_document());
      return;
    }
    const pointer = pointerOf(read);
    this.#settling = this.#deps.writes(
      afterRun(
        this.#foregroundCreate,
        placeSelection(
          structure,
          { text: read.text, pages: read.pages, ...(pointer && { pointer }) },
          (outcome) => this.#land(outcome, gesture, read),
        ),
      ),
    );
  }

  #land(outcome: PlaceOutcome, gesture: number, read: ReadSelection): void {
    if (gesture !== this.#gesture) return;
    if (selectionCollapsed(this.#deps.containerEl)) return;
    if (outcome.kind === "unreadable") {
      this.#notify(m.pdf_selection_unreadable());
      return;
    }
    if (outcome.kind === "unplaced") {
      this.#notify(m.pdf_selection_unplaced());
      return;
    }
    const { selected: captured, visible, trimmed, via } = outcome.placement;
    if (visible || via === "pointer") {
      const shown = this.#shown(visible, captured, trimmed);
      // A pointer placement saves the glyphs under the pointer's path, which
      // the text layer can show elsewhere: past the tolerance the popup would
      // offer to save other text than the page shows.
      if (via === "pointer" && shown.distance > SHOWN_TOLERANCE) {
        this.#notify(m.pdf_selection_unplaced());
        return;
      }
      if (shown.move) this.#select(shown.move, read.backward);
    }
    if (trimmed) this.#notify(m.pdf_selection_two_pages());
    this.#offerOrAnnotate(captured, read.pages);
  }

  #readerSelected(selection: TextSelectionState): void {
    if (selection === "adjusting") {
      update(this.#deps.surface, adjustSelection);
      return;
    }
    const annotatable = selection && annotatableText(selection.pages);
    if (!annotatable) {
      this.#leaveDraft();
      return;
    }
    const { selected, trimmed } = annotatable;
    if (trimmed) {
      this.#notify(m.pdf_selection_two_pages());
      this.#deps.readerSelection?.endOn(
        selected.nextPageRects ? selected.pageIndex + 1 : selected.pageIndex,
      );
      return;
    }
    const gesture = ++this.#gesture;
    this.#settling = this.#deps.writes(
      landAfter(this.#foregroundCreate, () => {
        if (gesture === this.#gesture) this.#offerOrAnnotate(selected, []);
      }),
    );
  }

  #offerOrAnnotate(
    captured: SelectedText,
    pages: readonly SelectionPage[],
  ): void {
    const { armed, colors, floating } = this.#state();
    const adjusted =
      floating.kind === "create" && floating.step === "adjusting";
    if (isSelectionTool(armed) && !adjusted) {
      this.#leaveDraft();
      this.#create({
        type: armed,
        color: colors[armed],
        comment: "",
        ...selectionDraft(captured),
      });
      return;
    }
    const anchorAt =
      this.#anchorOf(captured) ?? anchorFractionOf(pages, captured.pageIndex);
    if (!anchorAt) {
      this.#notify(m.pdf_selection_unplaced());
      return;
    }
    if (!adjusted && !this.#pointOf(anchorAt, { inView: true })) {
      this.#notify(m.pdf_selection_out_of_view());
      return;
    }
    if (adjusted) this.#preloadForSave(captured.pageIndex);
    update(this.#deps.surface, captureSelection({ captured, anchorAt }));
  }

  #pointerOf(
    read: ReadSelection,
    press: Press | null,
    release: Point | null,
  ): PointerSelection | undefined {
    const ordered = read.pages.toSorted((a, b) => a.pageIndex - b.pageIndex);
    const pageOf = (pageIndex: number | undefined) =>
      this.#deps.pages().find((page) => page.pageIndex === pageIndex);
    const first = pageOf(ordered[0]?.pageIndex);
    const last = pageOf(ordered.at(-1)?.pageIndex);
    const start = first && edgeGlyph(read.range, first, "start");
    const end = last && edgeGlyph(read.range, last, "end");
    const [anchorEdge, headEdge] = read.backward ? [end, start] : [start, end];
    // A press that never moved, such as a long touch, made no span of its
    // own: the selection it left is the one to place.
    if (press && release && stillPress(press, release))
      return anchorEdge && headEdge
        ? { anchor: anchorEdge, head: headEdge, mode: "chars" }
        : undefined;
    const anchor = (press && !press.extend ? press.at : null) ?? anchorEdge;
    const releasedOn = release ? this.#readerPageUnder(release) : null;
    const head =
      (release && releasedOn ? pagePointOf(releasedOn, release) : null) ??
      headEdge;
    if (!anchor || !head) return undefined;
    return { anchor, head, mode: press?.mode ?? "chars" };
  }

  /**
   * What the page should show of a placement: the saved text's own range when
   * it lies nearer the saved rectangles than the selection the user made, else
   * that selection, as the text layer can hold a page's glyphs twice or out of
   * order and the move then lands off. With it, how far the shown range lies.
   */
  #shown(
    visible: VisibleRange | null,
    captured: SelectedText,
    trimmed: boolean,
  ): { move: Range | null; distance: number } {
    const pages = this.#deps.pages();
    const distanceOf = (range: Range) =>
      selectionDistance(range, pages, captured);
    const selection = this.#deps.containerEl.win.getSelection();
    const made = selection?.rangeCount === 1 ? selection.getRangeAt(0) : null;
    const moved = visible && this.#rangeOf(visible);
    if (!moved)
      return {
        move: null,
        distance: made ? distanceOf(made) : Number.POSITIVE_INFINITY,
      };
    const distance = distanceOf(moved);
    if (trimmed || !made) return { move: moved, distance };
    const kept = distanceOf(made);
    return kept <= distance
      ? { move: null, distance: kept }
      : { move: moved, distance };
  }

  #rangeOf(visible: VisibleRange): Range | null {
    const at = (
      { pageIndex, offset }: VisibleRange["start"],
      prefer: "start" | "end",
    ) => {
      const page = this.#deps
        .pages()
        .find((one) => one.pageIndex === pageIndex);
      const layer = page && textLayerOf(page.view);
      return layer ? layerPosition(layer, offset, prefer) : null;
    };
    const start = at(visible.start, "start");
    const end = at(visible.end, "end");
    if (!start || !end) return null;
    const range = this.#deps.containerEl.doc.createRange();
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset);
    return range.collapsed ? null : range;
  }

  #select(range: Range, backward: boolean): void {
    const selection = this.#deps.containerEl.win.getSelection();
    if (!selection) return;
    if (backward)
      selection.setBaseAndExtent(
        range.endContainer,
        range.endOffset,
        range.startContainer,
        range.startOffset,
      );
    else
      selection.setBaseAndExtent(
        range.startContainer,
        range.startOffset,
        range.endContainer,
        range.endOffset,
      );
    this.#hold(selection);
  }

  #anchorOf({
    pageIndex,
    rects,
    nextPageRects,
  }: SelectedText): AnchorAt | null {
    const spans = [
      this.#linesOf(pageIndex, rects),
      this.#linesOf(pageIndex + 1, nextPageRects ?? []),
    ].filter((span) => span !== null);
    const first = spans[0];
    if (!first) return null;
    const last = first.lines.reduce((a, b) => (b.fy > a.fy ? b : a));
    const below: AnchorAt = {
      pageIndex: first.pageIndex,
      fx: first.fx,
      fy: last.fy,
      top: last.top,
    };
    if (this.#pointOf(below, { inView: true })) return below;
    // A selection taller than the view, such as a whole page, has its bottom
    // out of view: the popup goes under its lowest line in view that leaves
    // the popup room below.
    const bottom = this.#deps.containerEl.win.innerHeight;
    const inView = spans
      .flatMap(({ pageIndex: index, fx, lines }) =>
        lines.flatMap((line) => [
          { pageIndex: index, fx, fy: line.fy, top: line.top },
          { pageIndex: index, fx: line.fx, fy: line.fy, top: line.top },
        ]),
      )
      .flatMap((at) => {
        const point = this.#pointOf(at, { inView: true });
        return point ? [{ at, roomy: point.y + POPUP_ROOM <= bottom }] : [];
      })
      .toSorted(({ at: a }, { at: b }) =>
        a.pageIndex === b.pageIndex ? b.fy - a.fy : b.pageIndex - a.pageIndex,
      );
    return (inView.find(({ roomy }) => roomy) ?? inView[0])?.at ?? below;
  }

  /**
   * Each rectangle's bottom middle and top, and the middle of them all, as
   * page fractions.
   */
  #linesOf(
    pageIndex: number,
    rects: SelectedText["rects"],
  ): {
    pageIndex: number;
    fx: number;
    lines: { fx: number; fy: number; top: number }[];
  } | null {
    const page = this.#deps.pages().find((one) => one.pageIndex === pageIndex);
    if (!page || rects.length === 0) return null;
    const box = pageContentBox(page.view.div);
    if (box.width <= 0 || box.height <= 0) return null;
    const { transform } = page.view.viewport;
    const boxes = rects.map(([x1, y1, x2, y2]) => {
      const [ax, ay] = applyTransform(transform, x1, y1);
      const [bx, by] = applyTransform(transform, x2, y2);
      return {
        left: Math.min(ax, bx),
        right: Math.max(ax, bx),
        top: Math.min(ay, by),
        bottom: Math.max(ay, by),
      };
    });
    const left = Math.min(...boxes.map((one) => one.left));
    const right = Math.max(...boxes.map((one) => one.right));
    return {
      pageIndex,
      fx: (left + right) / 2 / box.width,
      lines: boxes.map((one) => ({
        fx: (one.left + one.right) / 2 / box.width,
        fy: one.bottom / box.height,
        top: one.top / box.height,
      })),
    };
  }

  #hold(selection: Selection): void {
    const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
    this.#held = { anchorNode, anchorOffset, focusNode, focusOffset };
  }

  #holds(selection: Selection): boolean {
    const held = this.#held;
    return (
      held !== null &&
      held.anchorNode === selection.anchorNode &&
      held.anchorOffset === selection.anchorOffset &&
      held.focusNode === selection.focusNode &&
      held.focusOffset === selection.focusOffset
    );
  }

  #restLater(): void {
    if (this.#press) return;
    this.#stopResting();
    const win = this.#deps.containerEl.win;
    const selection = win.getSelection();
    const pagesEl = this.#deps.pagesEl();
    if (
      !selection ||
      selection.isCollapsed ||
      !pagesEl?.contains(selection.anchorNode) ||
      this.#holds(selection)
    )
      return;
    this.#resting = win.setTimeout(() => {
      this.#resting = null;
      this.#place((read) => this.#pointerOf(read, null, null));
    }, REST_DELAY);
  }

  #stopResting(): void {
    if (this.#resting === null) return;
    this.#deps.containerEl.win.clearTimeout(this.#resting);
    this.#resting = null;
  }

  #notify(message: string): void {
    this.#deps.bridge.runAndForget(this.#deps.notifier.show(message));
  }

  #inPages(target: Node | null, client: Point): boolean {
    const pagesEl = this.#deps.pagesEl();
    if (!pagesEl) return false;
    if (target instanceof Node) return pagesEl.contains(target);
    const box = pagesEl.getBoundingClientRect();
    return (
      client.x >= box.left &&
      client.x <= box.right &&
      client.y >= box.top &&
      client.y <= box.bottom
    );
  }

  anchor(): PopupAnchor | null {
    const floating = this.#floating();
    if (floating.kind !== "create") return null;
    const at = this.#pointOf(floating.anchorAt, { inView: true });
    if (!at || !this.#deps.readerSelection) return at;
    const text = this.#edgesOf(floating.captured);
    return {
      x: at.x,
      y: text.bottom + SELECTION_HANDLE_ROOM_PX,
      selection: { clearTop: text.top - SELECTION_HANDLE_ROOM_PX, text },
    };
  }

  text(): Span | null {
    const floating = this.#floating();
    if (floating.kind !== "create") return null;
    const { top, bottom } = this.#edgesOf(floating.captured);
    return Number.isFinite(top) && Number.isFinite(bottom)
      ? { top, bottom }
      : null;
  }

  #edgesOf({ pageIndex, rects, nextPageRects }: SelectedText): Span {
    const aboveView = Number.NEGATIVE_INFINITY;
    const belowView = Number.POSITIVE_INFINITY;
    const lines = (index: number, on: SelectedText["rects"]) =>
      this.#linesOf(index, on)?.lines ?? [];
    const inWindow = (index: number, fy: number) =>
      this.#pointOf({ pageIndex: index, fx: 0, fy }, { inView: false })?.y;
    const lastPage = nextPageRects ? pageIndex + 1 : pageIndex;
    const tops = lines(pageIndex, rects).map(({ top }) => top);
    const bottoms = lines(lastPage, nextPageRects ?? rects).map(({ fy }) => fy);
    return {
      top: inWindow(pageIndex, Math.min(...tops)) ?? aboveView,
      bottom: inWindow(lastPage, Math.max(...bottoms)) ?? belowView,
    };
  }

  /**
   * Where an anchor lies in the window, or null off its page or out of view.
   * A line that the scroller's edge cuts holds its anchor at that edge.
   */
  #pointOf(at: AnchorAt, { inView }: { inView: boolean }): Point | null {
    const page = this.#deps
      .pages()
      .find(({ pageIndex }) => pageIndex === at.pageIndex);
    if (!page) return null;
    const rect = pageContentBox(page.view.div);
    if (rect.width <= 0 || rect.height <= 0) return null;
    const point = {
      x: rect.left + at.fx * rect.width,
      y: rect.top + at.fy * rect.height,
    };
    if (!inView) return point;
    const top =
      at.top === undefined ? point.y : rect.top + at.top * rect.height;
    return anchorInView(
      this.#deps.pagesEl() ?? this.#deps.containerEl,
      point,
      top,
    );
  }

  #pressedPage(event: PointerEvent): ReaderPage | null {
    const page = this.#readerPageUnder({ x: event.clientX, y: event.clientY });
    return page?.view.div.contains(event.target as Node | null) ? page : null;
  }

  #readerPageUnder({ x, y }: Point): ReaderPage | null {
    return (
      this.#deps.pages().find(({ view }) => {
        const rect = view.div.getBoundingClientRect();
        return (
          x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom
        );
      }) ?? null
    );
  }
}

function sheetStatus(
  { capability, now }: Pick<CreatePopupRowInput, "capability" | "now">,
  saving: boolean,
): EditorSheetStatus {
  const controls = fieldEditorControls(
    capabilityBlock(capability, now),
    null,
    now,
  );
  return {
    ...controls,
    readOnly: saving,
    hint: saving
      ? m.annot_view_card_saving()
      : (controls.hint ?? saveShortcutHint(Platform)),
  };
}

export function saveShortcutHint({
  isMacOS,
  isMobile,
}: Pick<typeof Platform, "isMacOS" | "isMobile">): string | null {
  if (isMobile) return null;
  return isMacOS
    ? m.pdf_create_popup_comment_hint_mac()
    : m.pdf_create_popup_comment_hint();
}

function selectionDraft(captured: SelectedText) {
  return {
    text: captured.text,
    position: {
      pageIndex: captured.pageIndex,
      rects: captured.rects,
      ...(captured.nextPageRects && {
        nextPageRects: captured.nextPageRects,
      }),
    },
  };
}

function previousAnnotations(
  records: readonly AnnotationRecord[],
): { pageLabel: string; pageIndex: number }[] {
  return records.flatMap((record) =>
    record.pageLabel !== null && "pageIndex" in record.position
      ? [{ pageLabel: record.pageLabel, pageIndex: record.position.pageIndex }]
      : [],
  );
}

function anchorFractionOf(
  pages: readonly SelectionPage[],
  pageIndex: number,
): AnchorAt | null {
  const page = pages.find((one) => one.pageIndex === pageIndex);
  if (!page || page.clientRects.length === 0) return null;
  const width = page.box.right - page.box.left;
  const height = page.box.bottom - page.box.top;
  if (width <= 0 || height <= 0) return null;
  const left = Math.min(...page.clientRects.map((rect) => rect.left));
  const right = Math.max(...page.clientRects.map((rect) => rect.right));
  const bottom = Math.max(...page.clientRects.map((rect) => rect.bottom));
  return {
    pageIndex,
    fx: ((left + right) / 2 - page.box.left) / width,
    fy: (bottom - page.box.top) / height,
  };
}
