import type { NewAnnotationKey } from "#core/unsent-annotation/new-key.ts";
import type { CardBlock } from "#obsidian/annot-view/card-controls.ts";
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

import { AppContext } from "@zotlit/obsidian-kit/app-context.ts";
import type { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { Platform } from "@zotlit/obsidian-kit/platform.ts";
import { watch } from "@zotlit/obsidian-kit/view-atoms.ts";
import type {
  PdfPosition,
  PdfTextStructure,
  SelectedText,
} from "@zotlit/pdf-structure";
import { annotatableText } from "@zotlit/pdf-structure";
import type { EffectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import {
  withLogCategory,
  logLevelEnabled,
} from "@zotlit/plugin-kernel/effect-log.ts";
import { themeHook } from "@zotlit/plugin-kernel/theme-hooks.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type {
  MadeMark,
  ReaderTextSelection,
  ReaderTool,
  SelectedText as ReaderWords,
  TextSelectionState,
  ToolsContribution,
} from "@zotlit/reader-api";

import type { PdfPoint, PdfRect } from "./geometry-edit.ts";
import { captureRect } from "./geometry-edit.ts";
import type { Point } from "./hit-test.ts";
import { CLICK_SLOP, distance, TOUCH_SLOP } from "./hit-test.ts";
import type { HostedReader } from "./hosted-reader.ts";
import { InkStroke } from "./ink-stroke.ts";
import type { MarkPopupHost } from "./mark-popup-host.ts";
import type { Span } from "./mark-popup.tsx";
import { PopupColumn } from "./mark-popup.tsx";
import type {
  BindingWrites,
  CreateFailure,
  CreateWrite,
  MarkPlace,
  WriteRun,
} from "./operations.ts";
import {
  createMark,
  landAfter,
  landPlace,
  oneAtATime,
  placeWithNoText,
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
  FloatingDraft,
  PendingStroke,
  ReaderSurfaceState,
} from "./reader-surface-state.ts";
import {
  appendPendingStroke,
  arm,
  beginCapture,
  cancelCapture,
  captureSelection,
  clearFloating,
  dropPendingStroke,
  endCapture,
  draftToSave,
  finishTextDraft,
  hasWords,
  moveCapture,
  openTextDraft,
  saveDraft,
  refitTextDraft,
  reopenDraft,
  selectCapture,
  selectDraft,
  selectTextDraft,
  settlePendingStroke,
  textDraftPosition,
  typeComment,
} from "./reader-surface-state.ts";
import type { OverlayPageView } from "./render.ts";
import { interfaceFont } from "./render.ts";
import type { SelectOptions } from "./selection.ts";
import {
  anchorInView,
  applyTransform,
  pageContentBox,
  pdfPointAt,
  capturePress,
  releaseCapture,
} from "./surface.ts";
import type {
  ClickTool,
  MarkTool,
  SelectionTool,
  ToolColorStore,
} from "./tools.ts";
import { gestureOf, isClickTool, isSelectionTool } from "./tools.ts";

import { randomAnnotationKey } from "#core/unsent-annotation/new-key.ts";
import {
  capabilityBlock,
  fieldEditorControls,
  editingLive,
  textFieldWording,
} from "#obsidian/annot-view/card-controls.ts";
import { EditorSheetSlot } from "#obsidian/annot-view/comment-parts.tsx";

const NOTE_SIZE = 22;

/**
 * Room under an anchor for the create popup, in CSS pixels: Obsidian sets a
 * popover 20 px under its point, and the popup's row of verbs stands 34 px
 * tall. With less room up to the window's bottom, Obsidian turns the popup
 * above the point, over the text, and back under it at the next scroll.
 */
export const POPUP_ROOM = 64;

let inkGroupSerial = 0;

function nextInkGroup(): string {
  inkGroupSerial += 1;
  return `ink-${inkGroupSerial}`;
}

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
  "createAnnotation" | "typeNewAnnotation" | "hold"
>;

export interface CreationGestures {
  press: (event: PointerEvent) => void;
  settle: (event: PointerEvent) => void;
  grab: (event: PointerEvent, options: { onMark: () => boolean }) => void;
  move: (event: PointerEvent) => void;
  release: (event: PointerEvent) => void;
  cancel: (event: PointerEvent) => void;
  putDown: () => void;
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
  typed?: DraftPlace;
  group?: string;
  background?: boolean;
  uninterruptible?: boolean;
  settle?: (annotationKey: string | null) => void;
}

interface DraftPlace {
  readonly key: NewAnnotationKey;
  readonly structure: PdfTextStructure | null;
  known: MarkPlace;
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
  reportCreateFailure: (failure: CreateFailure) => void;
  notifier: Pick<Notifier["Service"], "show">;
  /** The element that scrolls the pages: a press inside it may start a text selection. */
  pagesEl: () => HTMLElement | null;
  /** The page the reader shows now. */
  currentPage: () => number | null;
  focusReader: () => void;
  reader: Pick<HostedReader, "contribute">;
  colors: ToolColorStore;
  surface: ReaderSurface;
  recolor: (annotationKey: string, color: string) => void;
  readerSelection: ReaderTextSelection;
  annotations: AnnotationCreates;
  bridge: Pick<EffectBridge, "runSync" | "runPromiseExit" | "runAndForget">;
  writes: BindingWrites;
  now: () => Temporal.Instant;
}

export class MarkCreation implements CreationGestures, Disposable {
  readonly #deps;
  readonly #surfaces = new DisposableStack();
  #foregroundCreate: WriteRun | null = null;
  #settling: WriteRun | null = null;
  #gesture = 0;
  #touch: { readonly pointerId: number; readonly at: Point } | null = null;
  #draftPlace: DraftPlace | null = null;
  #clickPress: ClickPress | null = null;
  #capturing: { pointerId: number; page: ReaderPage } | null = null;
  #stroke: InkStroke | null = null;
  #pinching: number | null = null;
  readonly #inking = oneAtATime();
  readonly #tools: ToolsContribution;
  #strokeSerial = 0;
  #inkGroup: string | null = null;

  constructor(deps: MarkCreationDeps) {
    this.#deps = deps;
    this.#surfaces.defer(
      watch(deps.surface.registry, deps.surface.model.draft, (now, before) =>
        this.#draftChanged(now, before ?? null),
      ),
    );
    this.#surfaces.defer(
      watch(deps.surface.registry, deps.surface.model.armed, (armed) => {
        if (armed !== "ink") this.#discardStroke();
        this.#dropClickPress();
        if (armed !== null) this.finishDraft();
      }),
    );
    this.#tools = this.#surfaces.use(this.#offerTools());
    this.#surfaces.defer(
      deps.readerSelection.subscribe((words) => this.#wordsChosen(words)),
    );
  }

  #offerTools(): ToolsContribution {
    const { reader, surface } = this.#deps;
    const { registry, model } = surface;
    const offered = (): readonly ReaderTool[] =>
      registry.get(model.tools).map((tool) => ({
        ...tool,
        held: (on) => update(surface, arm(on ? tool.id : null)),
      }));
    const tools = reader.contribute("tools", offered());
    this.#surfaces.defer(
      watch(registry, model.tools, () => tools.replace(offered())),
    );
    return tools;
  }

  get settled(): Promise<void> {
    return settledOf(this.#deps.bridge, this.#settling);
  }

  putDown(): void {
    this.#tools.putDown();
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
    if (
      !(event.target as Element | null)?.closest?.(`.${themeHook.pdfTextDraft}`)
    )
      this.finishDraft();
    this.#touch = null;
    if (this.#deps.popup.contains(event.target as Node)) return;
    if (event.pointerType === "touch")
      this.#touch = {
        pointerId: event.pointerId,
        at: { x: event.clientX, y: event.clientY },
      };
    else this.#leaveDraft();
  }

  settle({ pointerId, clientX: x, clientY: y }: PointerEvent): void {
    const touch = this.#touch;
    if (touch?.pointerId !== pointerId) return;
    this.#touch = null;
    if (distance(touch.at, { x, y }) < TOUCH_SLOP) this.#leaveDraft();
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
    const layer = page?.view.div.querySelector(".textLayer");
    if (!page || !layer) {
      this.#notify(m.pdf_selection_page_loading());
      return true;
    }
    if (!layer.textContent?.trim()) {
      this.#notify(m.pdf_selection_no_text());
      return true;
    }
    this.#deps.readerSelection.choosePage(page.pageIndex);
    return true;
  }

  unanchored({ wasOpen }: { wasOpen: boolean }): void {
    const floating = this.#floating();
    if (floating.kind !== "create") return;
    if (wasOpen || !hasWords(floating)) this.#leaveDraft();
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
    if (event.pointerId === this.#touch?.pointerId) this.#touch = null;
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
    this.#gesture++;
    this.#dropClickPress();
    this.#cancelCapture();
    this.#discardStroke();
    this.leaveDrafts();
    this.#surfaces.dispose();
  }

  #setColor(tool: MarkTool, color: string): void {
    setToolColor(this.#deps.surface, this.#deps.colors, { tool, color });
  }

  leaveDrafts(): void {
    if (selectDraft(this.#state())) update(this.#deps.surface, clearFloating);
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
      this.#leaveDraft();
      return true;
    }
    return false;
  }

  popupView(): ReactNode | undefined {
    const { floating, capability, capabilityAt } = this.#state();
    if (floating.kind !== "create") return undefined;
    const { app, surface, focusReader } = this.#deps;
    const save = () => update(surface, saveDraft);
    return createElement(
      AppContext,
      { value: app },
      createElement(
        PopupColumn,
        null,
        createElement(EditorSheetSlot, {
          app,
          surface: "popup",
          field: textFieldWording("comment"),
          value: floating.comment,
          onChange: (text) => update(surface, typeComment(text)),
          status: sheetStatus(
            capabilityBlock(capability, capabilityAt),
            floating.step === "saving",
            capabilityAt,
          ),
          onSubmit: save,
          commit: { label: m.pdf_toolbar_highlight(), run: save },
          onCancel: () => {
            this.#leaveDraft();
            focusReader();
          },
        }),
      ),
    );
  }

  async markWords(
    words: ReaderWords,
    { type, color }: { readonly type: SelectionTool; readonly color: string },
  ): Promise<MadeMark | null> {
    const captured = this.#annotatable(words);
    if (!captured) return null;
    this.#setColor(type, color);
    const made = Promise.withResolvers<string | null>();
    const run = this.#create(
      { type, color, comment: "", ...selectionDraft(captured) },
      { background: true, settle: made.resolve },
    );
    const key = run && (await made.promise);
    if (key === null) return null;
    return {
      recolor: ({ value }) => {
        this.#setColor(type, value);
        this.#deps.recolor(key, value);
      },
      comment: () => this.#deps.reveal(key, { commenting: true }),
    };
  }

  commentOnWords(words: ReaderWords): void {
    const captured = this.#annotatable(words);
    const anchorAt = captured && this.#anchorOf(captured);
    if (!anchorAt) return;
    update(
      this.#deps.surface,
      captureSelection({ key: this.#newKey(), captured, anchorAt }),
    );
    this.#readPlace();
  }

  #annotatable({ pages }: ReaderWords): SelectedText | null {
    const annotatable = annotatableText(pages);
    if (!annotatable) this.#notify(m.pdf_selection_unplaced());
    else if (annotatable.trimmed) this.#notify(m.pdf_selection_two_pages());
    return annotatable?.selected ?? null;
  }

  #draftChanged(now: FloatingDraft | null, before: FloatingDraft | null) {
    const ended = draftToSave(now, before);
    if (ended) this.#save(ended, { shown: ended === now });
    if (now) this.#storeWords(now);
  }

  #storeWords(draft: FloatingDraft): void {
    const place = this.#draftPlace;
    if (draft.step === "saving" || !place || place.key !== draft.key) return;
    this.#deps.bridge.runAndForget(
      this.#deps.annotations.typeNewAnnotation(
        this.#deps.attachmentKey,
        draft.key,
        hasWords(draft) ? { ...markOf(draft), ...place.known } : null,
      ),
    );
  }

  #readPlace(): void {
    const draft = selectDraft(this.#state());
    if (!draft) return;
    const { position } = markOf(draft);
    const { pageIndex } = position;
    const page = this.#deps.pages().find((one) => one.pageIndex === pageIndex);
    const place: DraftPlace = {
      key: draft.key,
      structure: this.#deps.structure(),
      known: placeWithNoText(position, page?.view.viewport.viewBox),
    };
    this.#draftPlace = place;
    const previous = previousAnnotations(this.#deps.records());
    this.#deps.writes(
      landPlace(position, { structure: place.structure, previous }, (known) => {
        place.known = known;
        const now = selectDraft(this.#state());
        if (now && this.#draftPlace === place) this.#storeWords(now);
      }),
    );
  }

  #save(draft: FloatingDraft, { shown }: { shown: boolean }): void {
    const { surface } = this.#deps;
    const place = this.#draftPlace;
    const typed =
      place && place.key === draft.key && hasWords(draft) ? place : undefined;
    const run = this.#create(markOf(draft), {
      typed,
      background: draft.kind === "create" || !shown,
      uninterruptible: true,
      settle: (key) => {
        if (key === null) {
          update(surface, reopenDraft(draft.key));
          return;
        }
        const now = this.#floating();
        if (now.kind === "create" && now.key === draft.key) {
          update(surface, clearFloating);
          this.#deps.reveal(key);
          this.#collapse();
        }
        if (typed) this.#deps.commentClosed(key);
      },
    });
    if (!run) update(surface, reopenDraft(draft.key));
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
    this.putDown();
    update(
      this.#deps.surface,
      openTextDraft({
        key: this.#newKey(),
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
    this.#readPlace();
  }

  #newKey(): NewAnnotationKey {
    return randomAnnotationKey(this.#deps.attachmentKey);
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

  finishDraft(): void {
    if (selectTextDraft(this.#state())?.step !== "typing") return;
    update(this.#deps.surface, finishTextDraft);
    if (logLevelEnabled("debug"))
      this.#deps.bridge.runSync(
        Effect.logDebug("A Text Draft was finished").pipe(
          Effect.annotateLogs({
            committed: selectTextDraft(this.#state()) !== null,
          }),
          withLogCategory("pdf-annotation-editor"),
        ),
      );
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
      typed,
      group,
      background,
      uninterruptible,
      settle,
      ...reveal
    }: CreateOptions = {},
  ): CreateWrite | null {
    if (!typed && !editingLive(this.#capability())) return null;
    const structure = typed?.structure ?? this.#deps.structure();
    if (!structure && !typed) {
      update(this.#deps.surface, cancelCapture);
      this.#deps.bridge.runSync(
        Effect.logWarning(
          "No text structure stands for this PDF; nothing was created",
        ).pipe(withLogCategory("pdf-annotation-editor")),
      );
      this.#deps.reportCreateFailure({
        reason: m.pdf_create_reason_no_document(),
        mayHaveArrived: false,
      });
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
        place: {
          structure,
          previous: previousAnnotations(this.#deps.records()),
          fallback: typed?.known,
        },
        draft: { type, color, comment, text, position },
        key: typed?.key,
        group,
        uninterruptible,
      },
      {
        created: (annotationKey) => {
          recordColorUse(surface, this.#deps.colors, color);
          if (foreground && this.#gesture === begun)
            this.#deps.reveal(annotationKey, reveal);
          if (disarm && this.#state().armed === type) this.putDown();
        },
        failed: this.#deps.reportCreateFailure,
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

  #collapse(): void {
    this.#deps.readerSelection.clear();
  }

  #capability(): EditingCapability {
    return this.#state().capability;
  }

  #wordsChosen(words: TextSelectionState): void {
    if (words === null) return;
    this.#leaveDraft();
    const { armed } = this.#state();
    if (words === "adjusting" || !isSelectionTool(armed)) return;
    const gesture = ++this.#gesture;
    this.#settling = this.#deps.writes(
      landAfter(this.#foregroundCreate, () => {
        const captured =
          gesture === this.#gesture ? this.#annotatable(words) : null;
        if (!captured) return;
        this.#create({
          type: armed,
          color: this.#state().colors[armed],
          comment: "",
          ...selectionDraft(captured),
        });
      }),
    );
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

  #notify(message: string): void {
    this.#deps.bridge.runAndForget(this.#deps.notifier.show(message));
  }

  anchor(): Point | null {
    const floating = this.#floating();
    if (floating.kind !== "create") return null;
    return this.#pointOf(floating.anchorAt, { inView: true });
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
  block: CardBlock | null,
  saving: boolean,
  now: Temporal.Instant,
): EditorSheetStatus {
  const controls = fieldEditorControls(block, null, now);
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

const markOf = (draft: FloatingDraft): MarkDraft & { position: PdfPosition } =>
  draft.kind === "create"
    ? {
        type: "highlight",
        color: draft.color,
        comment: draft.comment,
        ...selectionDraft(draft.captured),
      }
    : {
        type: "text",
        color: draft.color,
        comment: draft.text,
        text: "",
        position: textDraftPosition(draft),
      };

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
