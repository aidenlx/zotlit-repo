import type {
  LockBlock,
  LockedVerb,
} from "#core/annotation-repository/lock.ts";
import type { ReaderSessionHost } from "#core/reader-session/session.ts";
import type {
  CardBlock,
  CardControl,
} from "#obsidian/annot-view/card-controls.ts";
import type { CommentRenderer } from "#obsidian/annot-view/comment-render.ts";
import type { AnnotationDragStart } from "#obsidian/annot-view/drag-insert.ts";
import type {
  CaretPoint,
  ConflictActions,
  TextDraftActions,
  EditorSheet,
  HeldDraftActions,
} from "#obsidian/annot-view/editor-sheet.ts";
import type { EndTagSession } from "#obsidian/annot-view/tag-editor.tsx";
import type { CopyInstant } from "#obsidian/annotation-repository/capability-copy.ts";
import type { EditingCapability } from "#obsidian/annotation-repository/capability.ts";
import type { CapabilityNotices } from "#obsidian/annotation-repository/notices.ts";
import type {
  AnnotationRecord,
  AnnotationRepository,
  GeometryInput,
} from "#obsidian/annotation-repository/service.ts";
import type {
  MutationState,
  WriteFailure,
} from "#obsidian/annotation-repository/write.ts";
import { Effect } from "effect";
import type { App } from "obsidian";
import { Keymap, setIcon } from "obsidian";
import type { ReactNode, RefObject } from "react";
import { createElement } from "react";

import { markupToPlainText } from "@zotlit/db/annotation-markup";
import { confirm } from "@zotlit/obsidian-kit/confirm.ts";
import { registerDomEvent } from "@zotlit/obsidian-kit/disposables.ts";
import { raiseMenu } from "@zotlit/obsidian-kit/menu-events.ts";
import { showMenuAtButton } from "@zotlit/obsidian-kit/menu.ts";
import type { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { watch } from "@zotlit/obsidian-kit/view-atoms.ts";
import type {
  PdfPosition,
  RangeAdjustment,
  SelectedText,
} from "@zotlit/pdf-structure";
import { ANNOTATION_COLORS } from "@zotlit/plugin-kernel/annotation-colors.ts";
import type { EffectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { ReaderTextSelection } from "@zotlit/reader-api";

import { annotationColorMenu } from "./color-menu.ts";
import type { CreationGestures } from "./creation.ts";
import { inTextEntry, isEditGesture } from "./edit-gesture.ts";
import type {
  Arrow,
  EditablePosition,
  FreeTextContent,
  Grip,
  PdfPoint,
  RangeGrip,
  TextRotation,
} from "./geometry-edit.ts";
import {
  bodyRect,
  gripAt,
  HANDLE_RADIUS,
  handleLayout,
  isEditablePosition,
  isRangeGrip,
  keyedPosition,
  keyEdit,
  proposePosition,
  RANGE_HANDLE_PADDING,
  rangeGripAt,
  rangeHandles,
  releasedPosition,
} from "./geometry-edit.ts";
import type {
  HitPage,
  MarkSelectionPoint,
  PageBox,
  Point,
} from "./hit-test.ts";
import {
  distance,
  dragOutPageIndex,
  markAnchor,
  markTop,
  marksAtPoint,
  pagePointOf,
  resolveMarkClick,
  TOUCH_SLOP,
} from "./hit-test.ts";
import type { MarkPopupHost } from "./mark-popup-host.ts";
import type { MarkPopupTagSectionProps } from "./mark-popup-tags.tsx";
import { tagSectionShows } from "./mark-popup-tags.tsx";
import type {
  MarkPopupControlId,
  MarkPopupRowInput,
  SelectedMarkPopupProps,
  SelectedPopupComment,
  Span,
} from "./mark-popup.tsx";
import { markPopupRow, popupHolds, SelectedMarkPopup } from "./mark-popup.tsx";
import type { BindingWrites } from "./operations.ts";
import {
  closeCommentEditor,
  eraseMarks,
  logReportFailure,
  recolorMarks,
  reportWrite,
  reportWrites,
  saveGeometry,
  settledOf,
} from "./operations.ts";
import type { ReaderSurface } from "./reader-surface-model.ts";
import {
  current,
  modify,
  recordColorUse,
  update,
} from "./reader-surface-model.ts";
import type {
  ReaderSurfaceState,
  SelectedRowInput,
} from "./reader-surface-state.ts";
import {
  beginAdjust,
  cancelAdjust,
  endAdjust,
  hasWords,
  moveAdjust,
  selectAdjust,
  selectCanShowQuestion,
  selectSelectedRowInput,
  selectFloatingHead,
  selectMark,
  selectMarkHandles,
  selectGroup,
  selectSelectedDraft,
  selectSelectedKey,
  selectSelectedKeys,
  selectSelectedTagDraft,
  setCommenting,
  setTagging,
  stepStack,
} from "./reader-surface-state.ts";
import { readingOrder, stepReadingOrder } from "./reading-order.ts";
import type { OverlayPageView, PageRect, PdfPageAnnotation } from "./render.ts";
import {
  freeTextOf,
  interfaceFont,
  markTargets,
  unitPointOf,
  unitsPerPixel,
} from "./render.ts";
import {
  colorMenu,
  drawnBoxOf,
  anchorInView,
  pageBoxOf,
  pdfPointAt,
  pdfPointOf,
  nothingSelected,
  capturePress,
  releaseCapture,
  selectionCollapsed,
  unitsOf,
} from "./surface.ts";
import type { ToolColorStore } from "./tools.ts";

import { typeIcon } from "#core/annot-view/type-icon.ts";
import {
  firstLockRefusal,
  lockBlock,
} from "#core/annotation-repository/lock.ts";
import {
  decisionBlock,
  decisionOf,
} from "#obsidian/annot-view/card-conflict.ts";
import {
  fieldEditorControls,
  editingLive,
  heldTagDraft,
  heldTextDraft,
  pressControl,
  shownComment,
  draftHint,
  textFieldWording,
} from "#obsidian/annot-view/card-controls.ts";
import {
  copyText,
  deleteConfirmation,
  giveUpUnsent,
} from "#obsidian/annot-view/card-verbs.ts";
import { controlEntry } from "#obsidian/annot-view/comment-parts.tsx";
import { writeFailureMessage } from "#obsidian/annotation-repository/write.ts";

export type AnnotationEdits = Pick<
  AnnotationRepository["Service"],
  | "textDraftFor"
  | "deleteAnnotation"
  | "deleteAnnotations"
  | "discardTextDraft"
  | "closeEditor"
  | "closeTagEditor"
  | "discardTagDraft"
  | "editTextField"
  | "discardConflict"
  | "editTags"
  | "typeTag"
  | "keepBothComments"
  | "patchColor"
  | "patchColors"
  | "patchGeometry"
  | "retryTextDraft"
  | "retryWrite"
  | "submitTextField"
  | "submitTags"
>;

export interface SelectOptions {
  popup?: boolean;
  commenting?: boolean;
}

export interface MarkGestures extends Pick<
  CapabilityNotices["Service"],
  "tellClosedEdit"
> {
  revealAnnotation: ((annotationKey: string) => void) | null;
  reportBlockedGesture: () => void;
  blockedPress: (block: CardBlock) => void;
  allowEditing: (annotationKey: string) => void;
}

export interface MarkSelectionDeps {
  containerEl: HTMLElement;
  /** The reader's scroller of pages, which the popup's anchor must lie in. */
  pagesEl: () => HTMLElement | null;
  app: App;
  renderComment: CommentRenderer;
  libraryTagNames: (annotationKey: string) => Promise<readonly string[]>;
  popup: Pick<MarkPopupHost, "contains" | "sync">;
  selectionSurfaces: Pick<ReaderSessionHost, "onSelectionSurface">;
  marks: () => ReadonlyMap<number, readonly PdfPageAnnotation[]>;
  records: () => readonly AnnotationRecord[];
  pageAt: (pageIndex: number) => OverlayPageView | null;
  repaint: () => void;
  navigate: (annotationKey: string) => void;
  report: (annotationKeys: readonly string[]) => void;
  annotations: AnnotationEdits;
  bridge: Pick<EffectBridge, "runSync" | "runPromiseExit" | "runAndForget">;
  writes: BindingWrites;
  notifier: Notifier["Service"];
  colors: ToolColorStore;
  surface: ReaderSurface;
  gestures: MarkGestures;
  creation: () => CreationGestures | null;
  readerSelection: ReaderTextSelection | null;
  sortIndex: (position: PdfPosition) => Promise<string | null>;
  adjustRange: (adjustment: RangeAdjustment) => Promise<SelectedText | null>;
  textRotation: TextRotation;
  now: () => Temporal.Instant;
  dragOut:
    | ((event: AnnotationDragStart, annotation: AnnotationRecord) => void)
    | null;
}

export class MarkSelection implements Disposable {
  readonly #deps;
  readonly #surfaces = new DisposableStack();
  #at: Pick<MarkSelectionPoint, "pageIndex" | "point"> | null = null;
  readonly #sheet: RefObject<EditorSheet | null> = { current: null };
  #caretAt: CaretPoint | undefined;
  readonly #tagSection: RefObject<HTMLDivElement | null> = { current: null };
  readonly #endSession: RefObject<EndTagSession | null> = { current: null };
  readonly #suggest: RefObject<HTMLElement | null> = { current: null };
  #pressed: { at: Point; touch: boolean; onScroller: boolean } | null = null;
  #dragging: {
    pointerId: number;
    client: Point;
    tapFrom: Point | null;
  } | null = null;
  #touch: Disposable | null = null;
  #pressedHandle = false;
  #pressedStroke = false;
  #dragOutPage: HTMLElement | null = null;
  #adjusting = Promise.resolve();
  #ranging = Promise.resolve();
  #rangeAsk = 0;

  constructor(deps: MarkSelectionDeps) {
    this.#deps = deps;
  }

  get selected(): ReadonlySet<string> {
    return new Set(this.#selectedKeys());
  }

  get adjusted(): Promise<void> {
    return this.#adjusting;
  }

  get ranged(): Promise<void> {
    return this.#ranging;
  }

  load(): void {
    const { containerEl } = this.#deps;
    this.#surfaces.use(
      registerDomEvent(containerEl, "pointerdown", (event) => {
        this.#pressed = null;
        if (this.#isReaderControl(event.target)) return;
        const touch = event.pointerType === "touch";
        this.#pressed = {
          at: { x: event.clientX, y: event.clientY },
          touch,
          onScroller: touch && event.target === this.#deps.pagesEl(),
        };
        this.#pressGrip(event);
        if (!this.#dragging)
          this.#deps.creation()?.grab(event, {
            onMark: () => this.#onMark(event),
          });
        this.#keepTouch(event.target);
        this.#pressedStroke =
          event.button === 0 && this.#state().armed === "ink";
        this.#armDragOut(event);
      }),
    );
    this.#surfaces.use(
      registerDomEvent(containerEl, "dragstart", (event) => {
        const armed = this.#dragOutPage !== null;
        this.#disarmDragOut();
        const record = armed ? this.#record() : null;
        const { dataTransfer } = event;
        const { dragOut } = this.#deps;
        if (!record || !dataTransfer || !dragOut) return;
        dragGhost(
          containerEl.doc,
          { dataTransfer, clientX: event.clientX, clientY: event.clientY },
          record,
        );
        dragOut(
          {
            dataTransfer,
            currentTarget: containerEl,
            preventDefault: () => event.preventDefault(),
          },
          record,
        );
      }),
    );
    this.#surfaces.use(
      registerDomEvent(containerEl, "pointermove", (event) => {
        if (event.pointerId !== this.#dragging?.pointerId) {
          this.#deps.creation()?.move(event);
          return;
        }
        const client = { x: event.clientX, y: event.clientY };
        const { tapFrom } = this.#dragging;
        if (tapFrom && distance(tapFrom, client) < TOUCH_SLOP) return;
        this.#dragging = { ...this.#dragging, client, tapFrom: null };
        this.#propose();
      }),
    );
    this.#surfaces.use(
      registerDomEvent(containerEl, "pointerup", (event) => {
        if (event.pointerId === this.#dragging?.pointerId) this.#release();
        else this.#deps.creation()?.release(event);
        this.#tapScrollbar(event);
      }),
    );
    this.#surfaces.use(
      registerDomEvent(containerEl, "selectstart", (event) => {
        if (this.#dragging || this.#deps.creation()?.capturing)
          event.preventDefault();
      }),
    );
    this.#surfaces.use(
      registerDomEvent(containerEl, "pointercancel", (event) => {
        if (event.pointerId === this.#dragging?.pointerId) this.#cancelDrag();
        else this.#deps.creation()?.cancel(event);
      }),
    );
    this.#surfaces.use(
      registerDomEvent(containerEl, "lostpointercapture", (event) => {
        if (event.pointerId !== this.#dragging?.pointerId)
          this.#deps.creation()?.cancel(event);
      }),
    );
    this.#surfaces.use(
      registerDomEvent(containerEl, "click", (event) => this.#click(event)),
    );
    this.#surfaces.use(
      registerDomEvent(containerEl.doc, "pointerup", (event) => {
        this.#disarmDragOut();
        this.#deps.creation()?.settle(event);
      }),
    );
    this.#surfaces.use(
      registerDomEvent(containerEl, "keydown", (event) => {
        this.#key(event);
        if (!event.defaultPrevented) this.#deps.creation()?.key(event);
      }),
    );
    this.#surfaces.use(
      registerDomEvent(
        containerEl,
        "scroll",
        () => {
          if (this.#dragging) this.#propose();
          this.#deps.popup.sync();
        },
        { capture: true },
      ),
    );
    this.#surfaces.use(
      registerDomEvent(
        containerEl.doc,
        "pointerdown",
        (event) => {
          if (this.#dragging && event.pointerId !== this.#dragging.pointerId)
            this.#cancelDrag();
          this.#deps.creation()?.press(event);
          this.#outsidePress(event);
        },
        { capture: true },
      ),
    );
    this.#surfaces.use(
      registerDomEvent(
        containerEl.doc,
        "mousedown",
        (event) => this.#deps.creation()?.clicked(event),
        { capture: true },
      ),
    );
    this.#surfaces.use(
      registerDomEvent(containerEl.doc, "selectionchange", () => {
        if (
          this.#selectedKeys().length > 0 &&
          !selectionCollapsed(this.#deps.containerEl)
        )
          this.#apply(null);
        this.#deps.creation()?.changed();
      }),
    );
    const { readerSelection } = this.#deps;
    if (readerSelection)
      this.#surfaces.defer(
        readerSelection.subscribe((selected) => {
          if (selected !== null && this.#selectedKeys().length > 0)
            this.#apply(null);
        }),
      );
    const { registry, model } = this.#deps.surface;
    this.#surfaces.defer(
      watch(registry, model.selectedKeys, (keys) => {
        this.#deps.repaint();
        this.#deps.report(keys);
      }),
    );
    this.#surfaces.defer(
      watch(registry, model.floatingHead, (head, previous) => {
        const { kind, commenting } = head;
        if (kind !== "selected" || !commenting) this.#closeCommentEditor();
        if (previous.key === null) return;
        const stays = head.markId === previous.markId;
        if (previous.commenting && !(stays && commenting))
          this.#closeComment(previous.key);
        if (!previous.tagging || (stays && head.tagging)) return;
        this.#endTags();
        this.#submitTags(previous.key);
        this.#deps.bridge.runSync(
          this.#deps.annotations.closeTagEditor(previous.key),
        );
      }),
    );
  }

  select(
    annotationKey: string | null,
    { popup = true, commenting = false }: SelectOptions = {},
  ): void {
    this.#apply(annotationKey, null, { popup, commenting });
  }

  reveal(
    annotationKey: string,
    options: Pick<SelectOptions, "commenting"> = {},
  ): void {
    const { floating } = this.#state();
    if (floating.kind === "create" && hasWords(floating)) return;
    if (floating.kind === "text-draft" && floating.step === "typing") return;
    this.select(annotationKey, options);
  }

  selectMarks(annotationKeys: readonly string[]): void {
    if (annotationKeys.length < 2) {
      this.select(annotationKeys[0] ?? null, { popup: false });
      return;
    }
    this.#leaveCommentEditor();
    this.#at = null;
    update(this.#deps.surface, selectGroup(annotationKeys));
  }

  [Symbol.dispose](): void {
    this.#leaveCommentEditor();
    update(this.#deps.surface, setCommenting(false));
    this.#endTagSession();
    this.#disarmDragOut();
    this.#touch?.[Symbol.dispose]();
    this.#surfaces.dispose();
    this.#rangeAsk++;
    if (this.#selectedKeys().length > 0)
      update(this.#deps.surface, selectMark(null));
  }

  #apply(
    key: string | null,
    at: {
      pageIndex: number;
      point: Point;
      stack: readonly string[];
    } | null = null,
    { popup = true, commenting = false }: SelectOptions = {},
  ): void {
    if (key !== this.#selectedKey()) {
      this.#leaveCommentEditor();
    }
    this.#at =
      key !== null && at !== null
        ? { pageIndex: at.pageIndex, point: at.point }
        : null;
    update(
      this.#deps.surface,
      selectMark(key, {
        stack: at?.stack,
        quiet: !popup,
        commenting,
      }),
    );
  }

  get #ownsPress(): boolean {
    return this.#dragging !== null || this.#deps.creation()?.drawing === true;
  }

  /**
   * Obsidian listens for its swipe on the window. A touch keeps sending its
   * events to the element where it began, also after a repaint removes it.
   */
  #keepTouch(touched: EventTarget | null): void {
    this.#touch?.[Symbol.dispose]();
    this.#touch = null;
    if (!this.#ownsPress) return;
    this.#touch = registerDomEvent(
      touched as HTMLElement,
      "touchmove",
      (event) => {
        if (!this.#ownsPress) return;
        event.preventDefault();
        event.stopPropagation();
      },
      { passive: false },
    );
  }

  /** Android sends no `click` for a tap on the scrollbar at the side of the pages. */
  #tapScrollbar(event: PointerEvent): void {
    if (!this.#pressed?.onScroller) return;
    const client = { x: event.clientX, y: event.clientY };
    if (distance(this.#pressed.at, client) < TOUCH_SLOP) this.#click(event);
  }

  #click(event: MouseEvent): void {
    const pressed = this.#pressed;
    this.#pressed = null;
    if (this.#pressedHandle) {
      this.#pressedHandle = false;
      return;
    }
    if (this.#pressedStroke) {
      this.#pressedStroke = false;
      return;
    }
    // The browser sends the `click` of a finger only for a tap, and Android
    // moves its position near the edge of the screen.
    const client = pressed?.touch
      ? pressed.at
      : { x: event.clientX, y: event.clientY };
    const page = this.#isReaderControl(event.target)
      ? null
      : this.#pageUnder(client);
    const outcome = resolveMarkClick({
      page,
      travel: pressed === null ? 0 : distance(pressed.at, client),
      collapsed: this.#nothingSelected(),
      onLink: linkUnder(event.target),
      altKey: event.altKey,
      previous: this.#previous(),
    });
    switch (outcome.kind) {
      case "ignore":
        return;
      case "deselect":
        if (this.#selectedKeys().length > 0) this.#apply(null);
        return;
      case "select":
        if (page) {
          this.#deps.creation()?.putDown();
          this.#apply(outcome.key, {
            pageIndex: page.index,
            point: page.at.point,
            stack: outcome.stack,
          });
        }
        return;
    }
  }

  escape(): boolean {
    if (this.#selectedKeys().length === 0) return false;
    if (selectFloatingHead(this.#state()).tagging && this.#endTags(false))
      return true;
    if (this.#dragging) this.#cancelDrag();
    else this.#apply(null);
    return true;
  }

  copy(): boolean {
    const selected = this.#selectedKeys();
    if (selected.length === 0 || !this.#nothingSelected()) return false;
    const records = new Map(
      this.#deps.records().map((record) => [record.key, record]),
    );
    return copyText(selected.flatMap((key) => records.get(key) ?? []));
  }

  #key(event: KeyboardEvent): void {
    if (inTextEntry(event.target)) return;
    if (this.#geometryKey(event)) return;
    if (event.ctrlKey || event.metaKey) return;
    const walk =
      event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : null;
    if (walk !== null) {
      const order = readingOrder(this.#deps.records());
      const selected = this.#selectedKeys();
      const next = stepReadingOrder(
        order,
        order.find((key) => selected.includes(key)) ?? null,
        walk,
      );
      if (next === null) return;
      event.preventDefault();
      this.#apply(next);
      this.#deps.navigate(next);
      return;
    }
    if (event.key === "Delete" || event.key === "Backspace") {
      const selected = this.#selectedKeys();
      if (selected.length === 0) return;
      event.preventDefault();
      if (!this.#live()) {
        this.#deps.gestures.reportBlockedGesture();
        return;
      }
      const locked = this.#lockOn(selected, "delete");
      if (locked) this.#deps.gestures.blockedPress(locked);
      else if (selected.length === 1) this.#erase(selected);
      else
        void confirm(deleteConfirmation(selected.length), this.#deps.app).then(
          (confirmed) => {
            if (confirmed) this.#erase(selected);
          },
        );
      return;
    }
    const selected = this.#selectedKeys();
    if (selected.length === 0) return;
    const swatch = ANNOTATION_COLORS[Number(event.key) - 1];
    if (swatch !== undefined) {
      if (!isEditGesture(event)) return;
      if (this.#live()) {
        event.preventDefault();
        const locked = this.#lockOn(selected, "color");
        if (locked) this.#deps.gestures.blockedPress(locked);
        else this.#recolor(selected, swatch);
      }
      return;
    }
  }

  #geometryKey(event: KeyboardEvent): boolean {
    const arrow = ARROWS[event.key];
    const record = this.#record();
    if (!arrow || !record || !isEditablePosition(record.position)) return false;
    const mod = Keymap.isModifier(event, "Mod");
    if ((event.ctrlKey || event.metaKey) && !mod) return false;
    const edit = keyEdit(record.type, {
      shift: event.shiftKey,
      alt: event.altKey,
      mod,
    });
    if (!edit) return false;
    if (this.#dragging || selectAdjust(this.#state())) return true;
    event.preventDefault();
    if (!this.#live()) {
      this.#deps.gestures.reportBlockedGesture();
      return true;
    }
    const locked = lockBlock(record.lock, "geometry");
    if (locked) {
      this.#deps.gestures.blockedPress(locked);
      return true;
    }
    const surface = this.#deps.surface;
    const { position } = record;
    if (edit.kind === "range") {
      if (position.kind !== "pdf-rects") return true;
      update(surface, beginAdjust({ grip: edit.end, from: [0, 0] }));
      const ask = ++this.#rangeAsk;
      this.#adjusting = this.#deps
        .adjustRange({ position, end: edit.end, step: arrow })
        .then((selected) => {
          if (ask !== this.#rangeAsk) return;
          if (!selected) {
            update(surface, cancelAdjust);
            return;
          }
          update(surface, moveAdjust(rectsPositionOf(selected), selected.text));
          return this.#settle(record.key, "keyboard");
        })
        .catch((error: unknown) => {
          if (!this.#surfaces.disposed) update(surface, cancelAdjust);
          this.#deps.bridge.runSync(
            Effect.logWarning("Could not step a highlight's range").pipe(
              Effect.annotateLogs({
                error,
                annotationKey: record.key,
              }),
              withLogCategory("pdf-annotation-editor"),
            ),
          );
        });
      return true;
    }
    const page = this.#deps.pageAt(position.pageIndex);
    const keyed =
      page &&
      keyedPosition({
        confirmed: position,
        edit: edit.kind,
        arrow,
        viewBox: page.viewport.viewBox,
        text: this.#textContent(record),
      });
    if (!keyed) return true;
    update(surface, beginAdjust({ grip: keyed.grip, from: [0, 0] }));
    update(surface, moveAdjust(keyed.proposal));
    const saving = this.#settle(record.key, "keyboard");
    if (saving) this.#adjusting = saving;
    return true;
  }

  #pressGrip(event: PointerEvent): void {
    this.#pressedHandle = false;
    const record = this.#record();
    if (event.button !== 0 || !record || !this.#live()) return;
    const state = this.#state();
    if (!selectMarkHandles(state)) return;
    if (!state.marksVisible || selectAdjust(state)) return;
    if (!isEditablePosition(record.position)) return;
    const client = { x: event.clientX, y: event.clientY };
    const range = this.#rangeGripAt(record, client);
    if (range) {
      this.#holdGrip(event, range.grip, range.from);
      return;
    }
    const page = this.#deps.pageAt(record.position.pageIndex);
    if (!page) return;
    const box = drawnBoxOf(page);
    const point = unitsOf(box, { x: event.clientX, y: event.clientY });
    const rect = bodyRect(record);
    let body: [number, number, number, number] | null = null;
    if (rect) {
      const a = unitPointOf(page, [rect[0], rect[1]]);
      const b = unitPointOf(page, [rect[2], rect[3]]);
      body = [
        Math.min(a.x, b.x),
        Math.min(a.y, b.y),
        Math.max(a.x, b.x),
        Math.max(a.y, b.y),
      ];
    }
    const grip = gripAt({
      handles: handleLayout(record).map(({ grip, at }) => ({
        grip,
        at: unitPointOf(page, at),
      })),
      body,
      point,
      radius: HANDLE_RADIUS * unitsPerPixel(page),
    });
    if (!grip) return;
    this.#holdGrip(event, grip, pdfPointOf(page, point));
  }

  #holdGrip(event: PointerEvent, grip: Grip, from: PdfPoint): void {
    event.preventDefault();
    capturePress(this.#deps.pagesEl(), event);
    const client = { x: event.clientX, y: event.clientY };
    this.#dragging = {
      pointerId: event.pointerId,
      client,
      tapFrom: event.pointerType === "touch" ? client : null,
    };
    this.#pressedHandle = grip !== "body";
    update(this.#deps.surface, beginAdjust({ grip, from }));
  }

  #rangeGripAt(
    record: AnnotationRecord,
    client: Point,
  ): { grip: RangeGrip; from: PdfPoint } | null {
    const { pageIndex } = record.position as EditablePosition;
    const page = this.#deps.pageAt(pageIndex);
    if (!page) return null;
    const handles = rangeHandles(
      record,
      RANGE_HANDLE_PADDING * unitsPerPixel(page),
      this.#deps.textRotation,
    );
    const pointOn = (index: number): PdfPoint | null => {
      const on = this.#deps.pageAt(index);
      return on && pdfPointAt(on, client);
    };
    const grip = rangeGripAt(handles, pointOn);
    const on = handles.find((handle) => handle.grip === grip);
    const from = on && pointOn(on.pageIndex);
    return grip && from ? { grip, from } : null;
  }

  #propose(): void {
    const record = this.#record();
    const adjust = selectAdjust(this.#state());
    const dragging = this.#dragging;
    if (!record || !adjust || !dragging) return;
    if (!isEditablePosition(record.position)) return;
    if (isRangeGrip(adjust.grip)) {
      this.#proposeRange(record, adjust.grip, dragging.client);
      return;
    }
    const page = this.#deps.pageAt(record.position.pageIndex);
    if (!page) return;
    update(
      this.#deps.surface,
      moveAdjust(
        proposePosition({
          confirmed: record.position,
          grip: adjust.grip,
          from: adjust.from,
          to: pdfPointAt(page, dragging.client),
          viewBox: page.viewport.viewBox,
          text: this.#textContent(record),
        }),
      ),
    );
  }

  #textContent(record: AnnotationRecord): FreeTextContent {
    const win = this.#deps.containerEl.win;
    return {
      comment: freeTextOf(record),
      measure: (text, fontSize) => interfaceFont(win).measure(text, fontSize),
    };
  }

  #proposeRange(
    record: AnnotationRecord,
    grip: RangeGrip,
    client: Point,
  ): void {
    const position = record.position;
    if (position.kind !== "pdf-rects") return;
    const pages = [position.pageIndex, position.pageIndex + 1].flatMap(
      (pageIndex) => {
        const page = this.#deps.pageAt(pageIndex);
        return page ? [{ pageIndex, page, box: drawnBoxOf(page) }] : [];
      },
    );
    const [on] = pages
      .filter(
        ({ pageIndex }) => grip === "end" || pageIndex === position.pageIndex,
      )
      .toSorted(
        (a, b) => boxDistance(a.box, client) - boxDistance(b.box, client),
      );
    if (!on) return;
    const [x, y] = pdfPointAt(on.page, client);
    const ask = ++this.#rangeAsk;
    const surface = this.#deps.surface;
    this.#ranging = this.#deps
      .adjustRange({
        position,
        end: grip,
        point: { pageIndex: on.pageIndex, x, y },
      })
      .then((selected) => {
        if (ask !== this.#rangeAsk || !selected) return;
        update(surface, moveAdjust(rectsPositionOf(selected), selected.text));
      })
      .catch((error: unknown) => {
        this.#deps.bridge.runSync(
          Effect.logWarning("Could not place a highlight's dragged range").pipe(
            Effect.annotateLogs({
              error,
              annotationKey: record.key,
            }),
            withLogCategory("pdf-annotation-editor"),
          ),
        );
      });
  }

  #release(): void {
    this.#dragging = releaseCapture(this.#deps.pagesEl(), this.#dragging);
    const key = this.#selectedKey();
    const surface = this.#deps.surface;
    const settle = () =>
      key === null || this.#surfaces.disposed
        ? undefined
        : this.#settle(key, "pointer");
    const adjust = selectAdjust(current(surface));
    if (isRangeGrip(adjust?.grip ?? "body")) {
      this.#adjusting = this.#ranging.then(settle);
      return;
    }
    const record = this.#record();
    const page =
      record && isEditablePosition(record.position)
        ? this.#deps.pageAt(record.position.pageIndex)
        : null;
    if (adjust?.phase === "dragging" && record && page !== null) {
      update(
        surface,
        moveAdjust(
          releasedPosition({
            proposal: adjust.proposal,
            grip: adjust.grip,
            viewBox: page.viewport.viewBox,
            text: this.#textContent(record),
          }),
        ),
      );
    }
    const saving = settle();
    if (saving) this.#adjusting = saving;
  }

  #settle(key: string, input: GeometryInput): Promise<void> | undefined {
    const surface = this.#deps.surface;
    const text = selectAdjust(current(surface))?.text;
    const proposal = modify(surface, endAdjust);
    return proposal
      ? this.#saveGeometry(key, proposal, { text, input })
      : undefined;
  }

  #cancelDrag(): void {
    this.#dragging = releaseCapture(this.#deps.pagesEl(), this.#dragging);
    this.#rangeAsk++;
    update(this.#deps.surface, cancelAdjust);
  }

  #saveGeometry(
    key: string,
    proposal: EditablePosition,
    { text, input }: { text?: string; input: GeometryInput },
  ): Promise<void> {
    const surface = this.#deps.surface;
    const end = () => {
      if (selectAdjust(current(surface))?.proposal === proposal)
        update(surface, cancelAdjust);
    };
    if (!this.#live()) {
      end();
      this.#deps.gestures.reportBlockedGesture();
      return Promise.resolve();
    }
    return settledOf(
      this.#deps.bridge,
      this.#deps.writes(
        saveGeometry(this.#deps.annotations, this.#deps.notifier, {
          readSortIndex: this.#deps.sortIndex,
          key,
          proposal,
          text,
          input,
          end,
          now: () => this.#deps.now(),
          message: geometryFailureMessage,
        }),
      ),
    );
  }

  #outsidePress(event: PointerEvent): void {
    if (this.#selectedKeys().length === 0) return;
    const target = event.target as Node | null;
    if (this.#deps.containerEl.contains(target)) return;
    if (this.#deps.popup.contains(target)) return;
    if (this.#tagsContain(target)) return;
    if (this.#deps.selectionSurfaces.onSelectionSurface(target)) return;
    this.#apply(null);
  }

  popupView(content: HTMLElement): ReactNode | undefined {
    const input = selectSelectedRowInput(this.#state());
    if (!input) return undefined;
    const { annotation } = input;
    const row = markPopupRow(input);
    return createElement(SelectedMarkPopup, {
      app: this.#deps.app,
      row,
      activate: (id, node) => this.#activate(id, node, annotation),
      comment: this.#commentSlot(content, input, row.comment),
      conflict: this.#conflictSlot(input),
      tags: this.#tagSlot(content, input),
    });
  }

  #tagSlot(
    content: HTMLElement,
    input: MarkPopupRowInput,
  ): MarkPopupTagSectionProps | null {
    const { annotation, tagging } = input;
    const draft = selectSelectedTagDraft(this.#state());
    const block = input.blocks.tags;
    const held = heldTagDraft(block, draft, input.now);
    if (!tagSectionShows({ annotation, draft, tagging, held })) return null;
    const { annotations, surface } = this.#deps;
    return {
      sectionRef: this.#tagSection,
      endSession: this.#endSession,
      suggestRef: this.#suggest,
      annotation,
      draft,
      tagging,
      hint: draftHint(block, draft, input.now),
      held,
      heldActions: this.#heldTagsActions(annotation),
      libraryNames: () => this.#deps.libraryTagNames(annotation.key),
      onChange: (names) => {
        const state = this.#state();
        if (
          !selectFloatingHead(state).tagging &&
          !state.tagDrafts.has(annotation.key)
        )
          return;
        this.#deps.bridge.runSync(annotations.editTags(annotation.key, names));
      },
      onType: (text) =>
        this.#deps.bridge.runSync(annotations.typeTag(annotation.key, text)),
      onClose: () => update(surface, setTagging(false)),
      within: content,
    };
  }

  #tagsContain(node: Node | null): boolean {
    return (
      (this.#tagSection.current?.contains(node) ?? false) ||
      (this.#suggest.current?.contains(node) ?? false)
    );
  }

  #endTags(withText = true): boolean {
    const end = this.#endSession.current;
    end?.(withText);
    return end !== null;
  }

  #submitTags(annotationKey: string): void {
    this.#write(this.#deps.annotations.submitTags(annotationKey));
  }

  #commentSlot(
    content: HTMLElement,
    input: SelectedRowInput,
    control: CardControl | null,
  ): SelectedPopupComment | null {
    const { annotation } = input;
    const sheet = input.commenting
      ? this.#commentEditorSlot(content, input)
      : null;
    if (sheet) return sheet;
    if (control === null)
      return annotation.comment
        ? {
            kind: "view",
            html: annotation.comment,
            render: this.#deps.renderComment,
          }
        : null;
    const entry = controlEntry(control, (at) =>
      this.#pressComment(annotation, control, at),
    );
    const held = heldTextDraft(
      "comment",
      this.#deps.bridge.runSync(
        this.#deps.annotations.textDraftFor("comment", annotation.key),
      ),
      { block: input.blocks.comment, now: input.now },
    );
    if (held) {
      return {
        kind: "held",
        held,
        actions: this.#draftActions(annotation),
        entry,
      };
    }
    return {
      kind: "view",
      html: annotation.comment,
      render: this.#deps.renderComment,
      entry,
    };
  }

  #pressComment(
    annotation: AnnotationRecord,
    control: CardControl,
    caretAt?: CaretPoint,
  ): void {
    pressControl(control, {
      act: () => this.#openComment(annotation, caretAt),
      onBlocked: (block) => this.#deps.gestures.blockedPress(block),
    });
  }

  #conflictSlot(input: SelectedRowInput): SelectedMarkPopupProps["conflict"] {
    const { annotation } = input;
    if (!selectCanShowQuestion(this.#state(), annotation.key)) return null;
    const draft = this.#deps.bridge.runSync(
      this.#deps.annotations.textDraftFor("comment", annotation.key),
    );
    if (draft?.state.kind !== "conflict") {
      const decision = input.unsent && decisionOf(input.unsent, input.mutation);
      return (
        decision && {
          conflict: decision,
          block: decisionBlock(input.blocks, decision),
          actions: this.#decisionActions(input),
        }
      );
    }
    return {
      conflict: {
        write: "comment",
        attempted: draft.text,
        fresh: draft.state.fresh,
      },
      block: input.blocks.comment,
      actions: this.#draftActions(annotation),
    };
  }

  #decisionActions({ annotation, unsent }: SelectedRowInput): ConflictActions {
    const { annotations, app, bridge, gestures } = this.#deps;
    return {
      allowEditing: () => gestures.allowEditing(annotation.key),
      applyAgain: () => this.#write(annotations.retryWrite(annotation.key)),
      keepBoth: () => this.#write(annotations.keepBothComments(annotation.key)),
      discardConflict: () =>
        giveUpUnsent(annotation, unsent, {
          app,
          giveUp: () =>
            bridge.runSync(
              annotations.discardConflict(annotation.key, annotation),
            ),
        }),
    };
  }

  #draftActions(annotation: AnnotationRecord): TextDraftActions {
    const { annotations, gestures } = this.#deps;
    const discard = () =>
      this.#deps.bridge.runSync(
        annotations.discardTextDraft("comment", annotation.key),
      );
    return {
      save: () =>
        this.#write(annotations.submitTextField("comment", annotation.key)),
      allowEditing: () => gestures.allowEditing(annotation.key),
      discard,
      applyAgain: () =>
        this.#write(annotations.retryTextDraft("comment", annotation.key)),
      keepBoth: () => this.#write(annotations.keepBothComments(annotation.key)),
      discardConflict: discard,
    };
  }

  #heldTagsActions(annotation: AnnotationRecord): HeldDraftActions {
    const { annotations, gestures } = this.#deps;
    return {
      save: () => this.#write(annotations.submitTags(annotation.key)),
      allowEditing: () => gestures.allowEditing(annotation.key),
      discard: () =>
        this.#deps.bridge.runSync(annotations.discardTagDraft(annotation.key)),
    };
  }

  #commentEditorSlot(
    content: HTMLElement,
    input: SelectedRowInput,
  ): SelectedPopupComment | null {
    const { annotation } = input;
    const draft =
      selectSelectedDraft(this.#state()) ??
      (this.#sheet.current
        ? null
        : this.#deps.bridge.runSync(
            this.#deps.annotations.editTextField("comment", annotation.key),
          ));
    if (!draft && !this.#sheet.current) {
      update(this.#deps.surface, setCommenting(false));
      return null;
    }
    const close = (): void => {
      this.#takeEditorText(annotation);
      update(this.#deps.surface, setCommenting(false));
    };
    const save = (): void => {
      if (draft?.state.kind === "conflict") close();
      else this.#submitCommentEditor(annotation);
    };
    const shown = shownComment(annotation, draft);
    const caretAt = this.#caretAt;
    this.#caretAt = undefined;
    return {
      kind: "sheet",
      sheet: {
        sheetRef: this.#sheet,
        field: textFieldWording("comment"),
        value: shown,
        text: shown,
        status: this.#commentControls(input),
        onChange: (text) =>
          this.#deps.bridge.runSync(
            this.#deps.annotations.editTextField(
              "comment",
              annotation.key,
              text,
            ),
          ),
        onSubmit: save,
        onSave: save,
        onCancel: close,
        onLeave: close,
        within: content,
        caretAt,
      },
    };
  }

  #commentControls({ annotation, blocks, now }: SelectedRowInput) {
    return fieldEditorControls(
      blocks.comment,
      this.#deps.bridge.runSync(
        this.#deps.annotations.textDraftFor("comment", annotation.key),
      ),
      now,
    );
  }

  #takeEditorText(annotation: AnnotationRecord): void {
    const editor = this.#sheet.current;
    if (!editor) return;
    this.#deps.bridge.runSync(
      this.#deps.annotations.editTextField(
        "comment",
        annotation.key,
        editor.text(),
      ),
    );
  }

  #submitCommentEditor(annotation: AnnotationRecord): void {
    if (!this.#sheet.current) return;
    this.#takeEditorText(annotation);
    this.#write(
      this.#deps.annotations.submitTextField("comment", annotation.key),
    );
  }

  #leaveCommentEditor(): void {
    const annotation = this.#record();
    if (annotation) this.#takeEditorText(annotation);
    this.#closeCommentEditor();
  }

  #closeComment(annotationKey: string): void {
    const { annotations, gestures } = this.#deps;
    this.#runReport(closeCommentEditor(annotations, gestures, annotationKey));
  }

  #closeCommentEditor(): void {
    this.#sheet.current = null;
  }

  #activate(
    id: MarkPopupControlId,
    node: HTMLElement,
    annotation: AnnotationRecord,
  ): void {
    const { gestures } = this.#deps;
    switch (id) {
      case "color": {
        const menu = colorMenu(annotation.color, (hex) =>
          this.#recolor([annotation.key], hex),
        );
        raiseMenu(menu, {
          workspace: this.#deps.app.workspace,
          event: annotationColorMenu,
          info: { source: "pdf-mark", annotations: [annotation] },
        });
        showMenuAtButton(menu, node);
        return;
      }
      case "tags":
        this.#toggleTags(annotation);
        return;
      case "copy":
        copyText([annotation]);
        return;
      case "delete":
        this.#erase([annotation.key]);
        return;
      case "reveal":
        gestures.revealAnnotation?.(annotation.key);
        return;
      case "stack":
        this.#step();
        return;
    }
  }

  #openComment(annotation: AnnotationRecord, caretAt?: CaretPoint): void {
    this.#caretAt = caretAt;
    if (
      this.#deps.bridge.runSync(
        this.#deps.annotations.editTextField("comment", annotation.key),
      )
    )
      update(this.#deps.surface, setCommenting(true));
  }

  #toggleTags(annotation: AnnotationRecord): void {
    if (selectFloatingHead(this.#state()).tagging) {
      this.#endTagSession();
      return;
    }
    if (
      !this.#deps.bridge.runSync(
        this.#deps.annotations.editTags(annotation.key),
      )
    )
      return;
    this.#takeEditorText(annotation);
    update(this.#deps.surface, setTagging(true));
  }

  #endTagSession(): void {
    if (!this.#endTags()) update(this.#deps.surface, setTagging(false));
  }

  #recolor(annotationKeys: readonly string[], color: string): void {
    recordColorUse(this.#deps.surface, this.#deps.colors, color);
    this.#writes(
      recolorMarks(this.#deps.annotations, annotationKeys, color),
      "recolour",
    );
  }

  #erase(annotationKeys: readonly string[]): void {
    this.#writes(eraseMarks(this.#deps.annotations, annotationKeys), "delete");
  }

  #step(): void {
    update(this.#deps.surface, stepStack);
  }

  #write<E>(
    write: Effect.Effect<MutationState, E>,
    message?: (failure: WriteFailure, now: CopyInstant) => string,
  ): void {
    this.#runReport(
      reportWrite(this.#deps.notifier, write, {
        verb: "edit",
        now: () => this.#deps.now(),
        message,
      }),
    );
  }

  #writes<E>(
    writes: Effect.Effect<readonly MutationState[], E>,
    verb: string,
  ): void {
    this.#runReport(
      reportWrites(this.#deps.notifier, writes, {
        verb,
        now: () => this.#deps.now(),
      }),
    );
  }

  #runReport<A, E>(report: Effect.Effect<A, E>): void {
    this.#deps.bridge.runAndForget(logReportFailure(report));
  }

  #live(): boolean {
    return editingLive(this.#capability());
  }

  #lockOn(
    selected: readonly string[],
    verb: Extract<LockedVerb, "color" | "delete">,
  ): LockBlock | null {
    const locks = new Map(
      this.#deps.records().map(({ key, lock }) => [key, lock]),
    );
    const refused = firstLockRefusal(
      selected,
      verb,
      (key) => locks.get(key) ?? null,
    );
    return refused && lockBlock(refused.lock, verb);
  }

  #capability(): EditingCapability {
    return this.#state().capability;
  }

  #state(): ReaderSurfaceState {
    return current(this.#deps.surface);
  }

  #nothingSelected(): boolean {
    const { containerEl, readerSelection } = this.#deps;
    return nothingSelected(containerEl, readerSelection);
  }

  #selectedKey(): string | null {
    return selectSelectedKey(this.#state());
  }

  #selectedKeys(): readonly string[] {
    return selectSelectedKeys(this.#state());
  }

  #record(): AnnotationRecord | null {
    return selectSelectedRowInput(this.#state())?.annotation ?? null;
  }

  #armDragOut(event: PointerEvent): void {
    this.#disarmDragOut();
    if (event.button !== 0 || this.#dragging || this.#pressedStroke) return;
    if (this.#deps.creation()?.capturing) return;
    if (!this.#nothingSelected()) return;
    const record = this.#record();
    if (!record) return;
    const index = dragOutPageIndex({
      page: this.#pageUnder({ x: event.clientX, y: event.clientY }),
      selectedKey: record.key,
      canInsert: this.#deps.dragOut !== null,
    });
    const div = index === null ? null : this.#deps.pageAt(index)?.div;
    if (!div) return;
    div.draggable = true;
    this.#dragOutPage = div;
  }

  #disarmDragOut(): void {
    if (this.#dragOutPage) this.#dragOutPage.draggable = false;
    this.#dragOutPage = null;
  }

  #onMark(event: PointerEvent): boolean {
    const page = this.#pageUnder({ x: event.clientX, y: event.clientY });
    return page !== null && marksAtPoint(page.targets, page.at).length > 0;
  }

  #previous(): MarkSelectionPoint | null {
    const key = this.#selectedKey();
    return key !== null && this.#at !== null ? { key, ...this.#at } : null;
  }

  #isReaderControl(target: EventTarget | null): boolean {
    const pages = this.#deps.pagesEl();
    return pages !== null && !pages.contains(target as Node | null);
  }

  #pageUnder(client: Point): HitPage | null {
    for (const [index, annotations] of this.#deps.marks()) {
      const page = this.#deps.pageAt(index);
      if (!page) continue;
      const at = pagePointOf(pageBoxOf(page), client);
      if (at) return { index, targets: markTargets(page, annotations), at };
    }
    return null;
  }

  anchor(): Point | null {
    const key = this.#selectedKey();
    if (key === null) return null;
    const input = selectSelectedRowInput(this.#state());
    if (input && !popupHolds(input)) return null;
    const view = this.#deps.pagesEl() ?? this.#deps.containerEl;
    for (const { rects, box } of this.#drawn(key)) {
      const point = markAnchor(rects, box);
      const shown = point && anchorInView(view, point, markTop(rects, box));
      if (shown) return shown;
    }
    return null;
  }

  text(): Span | null {
    const key = this.#selectedKey();
    if (key === null) return null;
    const spans = [...this.#drawn(key)].flatMap(({ rects, box }) => {
      const point = markAnchor(rects, box);
      return point ? [{ top: markTop(rects, box), bottom: point.y }] : [];
    });
    if (spans.length === 0) return null;
    return {
      top: Math.min(...spans.map(({ top }) => top)),
      bottom: Math.max(...spans.map(({ bottom }) => bottom)),
    };
  }

  *#drawn(key: string): Generator<{
    rects: readonly PageRect[];
    box: PageBox;
  }> {
    for (const [index, annotations] of this.#deps.marks()) {
      const drawn = annotations.filter(
        ({ annotation }) => annotation.key === key,
      );
      const page = drawn.length === 0 ? null : this.#deps.pageAt(index);
      if (!page) continue;
      const [target] = markTargets(page, drawn);
      if (target) yield { rects: target.rects, box: pageBoxOf(page) };
    }
  }
}

const ARROWS: Partial<Record<string, Arrow>> = {
  ArrowLeft: "left",
  ArrowRight: "right",
  ArrowUp: "up",
  ArrowDown: "down",
};

function rectsPositionOf(selected: SelectedText): EditablePosition {
  return {
    kind: "pdf-rects",
    pageIndex: selected.pageIndex,
    rects: selected.rects.map(([x1, y1, x2, y2]) => [x1, y1, x2, y2]),
    ...(selected.nextPageRects && {
      nextPageRects: selected.nextPageRects.map(([x1, y1, x2, y2]) => [
        x1,
        y1,
        x2,
        y2,
      ]),
    }),
  };
}

function boxDistance(box: PageBox, { x, y }: Point): number {
  const dx = Math.max(box.left - x, 0, x - (box.left + box.width));
  const dy = Math.max(box.top - y, 0, y - (box.top + box.height));
  return Math.hypot(dx, dy);
}

function linkUnder(target: EventTarget | null): boolean {
  const node = target as Node | null;
  const element =
    node instanceof HTMLElement ? node : (node?.parentElement ?? null);
  return element?.closest("a[href], .linkAnnotation") != null;
}

function dragGhost(
  doc: Document,
  {
    dataTransfer,
    clientX,
    clientY,
  }: Pick<DragEvent, "clientX" | "clientY"> & { dataTransfer: DataTransfer },
  { type, text, comment }: AnnotationRecord,
): void {
  const ghost = doc.body.createDiv({ cls: "drag-ghost" });
  ghost.setCssProps({ left: `${clientX}px`, top: `${clientY}px` });
  const self = ghost.createDiv({ cls: "drag-ghost-self" });
  setIcon(self, typeIcon(type));
  self.createSpan({ text: markupToPlainText(text || comment || "") });
  dataTransfer.setDragImage(ghost, 0, 0);
  // oxlint-disable-next-line zotlit-obsidian/no-timer-yield -- the browser copies the drag image after dragstart returns; one deferral, not a loop.
  doc.win.setTimeout(() => ghost.remove(), 0);
}

export function geometryFailureMessage(
  failure: WriteFailure,
  now: CopyInstant,
): string {
  return writeFailureMessage(failure, now, m.pdf_adjust_failed);
}
