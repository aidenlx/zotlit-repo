import type {
  DocumentSource,
  PdfReader,
  ReaderHost,
  ReaderIntent,
} from "#/core/index.ts";
import type {
  Mounted,
  ReaderLayer,
  SourceMountRequest,
} from "#/obsidian/layer.ts";
import type { ClosingViewStateResult } from "#/obsidian/private.ts";
import type { WatchedReads } from "#/obsidian/source-reads.ts";
import type {
  ReadStall,
  SavedSource,
  SourcePhase,
} from "#/obsidian/source-state.ts";
import type { Menu, TFile, ViewStateResult, WorkspaceLeaf } from "obsidian";
import { EditableFileView, ItemView, Scope } from "obsidian";

import type { SourceResolver } from "@zotlit/reader-api";

import { fileOf, keptOf, keptValues } from "#/obsidian/kept.ts";
import { bindReaderKeys } from "#/obsidian/keys.ts";
import { watchReads } from "#/obsidian/source-reads.ts";
import {
  askResolver,
  namesSource,
  parseSavedSource,
  parseSource,
  savedOf,
  sourceStatus,
} from "#/obsidian/source-state.ts";

interface PendingMount {
  readonly file: TFile;
  readonly restored: boolean;
  readonly win: Window;
  readonly timer: number;
  focus: FocusRequest | null;
}

interface FocusRequest {
  readonly from: Element | null;
}

interface DisplayEntry {
  readonly title: string;
  readonly icon: string;
  readonly checked: boolean;
  readonly intent: ReaderIntent;
}

function ephemeral(state: unknown): {
  readonly subpath: string | null;
  readonly focus: boolean;
} {
  if (typeof state !== "object" || state === null) {
    return { subpath: null, focus: false };
  }
  const { subpath, focus } = state as Record<string, unknown>;
  return {
    subpath: typeof subpath === "string" && subpath !== "" ? subpath : null,
    focus: focus === true,
  };
}

function focusWhenReady(reader: PdfReader, request: FocusRequest): void {
  void reader.whenReady().then((document) => {
    if (document && reader.root.ownerDocument.activeElement === request.from)
      reader.focus();
  });
}

function addDisplayItems(
  menu: Menu,
  reader: PdfReader,
  t: ReaderHost["t"],
): void {
  const { zoom, spread, themed } = reader.state.get();
  const entries: readonly DisplayEntry[] = [
    {
      title: t("pdf_reader_fit_width"),
      icon: "lucide-move-horizontal",
      checked: zoom === "page-width",
      intent: { zoom: "page-width" },
    },
    {
      title: t("pdf_reader_fit_height"),
      icon: "lucide-move-vertical",
      checked: zoom === "page-height",
      intent: { zoom: "page-height" },
    },
    {
      title: t("pdf_reader_single_page"),
      icon: "lucide-rectangle-vertical",
      checked: spread === "none",
      intent: { spread: "none" },
    },
    {
      title: t("pdf_reader_two_page_odd"),
      icon: "lucide-book-open",
      checked: spread === "odd",
      intent: { spread: "odd" },
    },
    {
      title: t("pdf_reader_two_page_even"),
      icon: "lucide-book-open",
      checked: spread === "even",
      intent: { spread: "even" },
    },
    {
      title: t("pdf_reader_adapt_to_theme"),
      icon: "lucide-palette",
      checked: themed,
      intent: { themed: !themed },
    },
  ];
  for (const entry of entries) {
    menu.addItem((item) =>
      item
        .setSection("view")
        .setTitle(entry.title)
        .setIcon(entry.icon)
        .setChecked(entry.checked)
        .onClick(() => reader.set(entry.intent)),
    );
  }
}

export abstract class PdfReaderView extends EditableFileView {
  #pending: PendingMount | null = null;
  #mounted: Mounted | null = null;
  readonly #kept = new Map<string, string>();
  readonly #keptValues = keptValues(this.#kept, () => {
    void this.app.workspace.requestSaveLayout();
  });

  constructor(leaf: WorkspaceLeaf) {
    super(leaf);
    this.scope = new Scope(this.app.scope);
    bindReaderKeys(this.scope, () => this.reader);
  }

  protected abstract readerLayer(): ReaderLayer;

  get reader(): PdfReader | null {
    return this.#mounted?.reader ?? null;
  }

  override getViewType(): string {
    return this.readerLayer().viewType;
  }

  override getIcon(): string {
    return this.readerLayer().icon;
  }

  override getDisplayText(): string {
    return this.file?.basename ?? this.readerLayer().displayName;
  }

  override canAcceptExtension(extension: string): boolean {
    return extension === "pdf";
  }

  override onload(): void {
    super.onload();
    this.register(
      this.containerEl.onWindowMigrated(() => this.reader?.windowMigrated()),
    );
  }

  override async onLoadFile(file: TFile): Promise<void> {
    await super.onLoadFile(file);
    const win = this.containerEl.win;
    this.#pending = {
      file,
      restored:
        this.readerLayer().claimRestored(this.leaf) ||
        !this.app.workspace.layoutReady,
      win,
      timer: win.setTimeout(() => this.#mount(null), 0),
      focus: null,
    };
  }

  override getState(): Record<string, unknown> {
    const state = super.getState();
    return this.#kept.size === 0
      ? state
      : { ...state, kept: Object.fromEntries(this.#kept) };
  }

  override async setState(
    state: unknown,
    result: ViewStateResult,
  ): Promise<void> {
    const kept = keptOf(state);
    if (kept !== null || fileOf(state) !== this.file?.path) {
      this.#kept.clear();
      for (const [key, value] of kept ?? []) this.#kept.set(key, value);
    }
    await super.setState(state, result);
  }

  override setEphemeralState(state: unknown): void {
    super.setEphemeralState(state);
    const { subpath, focus } = ephemeral(state);
    const request = focus ? { from: this.containerEl.doc.activeElement } : null;
    const pending = this.#pending;
    if (pending) {
      pending.focus ??= request;
      if (subpath !== null) this.#mount(subpath);
      return;
    }
    const reader = this.reader;
    if (!reader) return;
    if (subpath !== null) void reader.navigate(subpath);
    if (request) focusWhenReady(reader, request);
  }

  override getEphemeralState(): Record<string, unknown> {
    const state = super.getEphemeralState();
    const position = this.reader?.position();
    return position ? { ...state, subpath: position.subpath } : state;
  }

  override async onUnloadFile(file: TFile): Promise<void> {
    this.#release();
    await super.onUnloadFile(file);
  }

  showSearch(): void {
    this.reader?.set({ find: { open: true } });
  }

  override onPaneMenu(menu: Menu, source: string): void {
    super.onPaneMenu(menu, source);
    const reader = this.reader;
    if (reader) addDisplayItems(menu, reader, this.readerLayer().t);
  }

  #mount(subpath: string | null): void {
    const pending = this.#pending;
    if (!pending) return;
    this.#pending = null;
    pending.win.clearTimeout(pending.timer);
    this.#mounted = this.readerLayer().mount({
      element: this.contentEl,
      kind: "view",
      file: pending.file,
      view: this,
      component: this,
      sourcePath: null,
      restored: pending.restored,
      kept: this.#keptValues,
      subpath,
    });
    if (pending.focus && this.#mounted)
      focusWhenReady(this.#mounted.reader, pending.focus);
  }

  #release(): void {
    const pending = this.#pending;
    this.#pending = null;
    if (pending) pending.win.clearTimeout(pending.timer);
    const mounted = this.#mounted;
    this.#mounted = null;
    mounted?.[Symbol.dispose]();
  }
}

export function viewCreator(
  layer: ReaderLayer,
): (leaf: WorkspaceLeaf) => PdfReaderView {
  class LayerView extends PdfReaderView {
    protected override readerLayer(): ReaderLayer {
      return layer;
    }
  }
  return (leaf) => new LayerView(leaf);
}

export function isPdfReaderView(view: unknown): view is PdfReaderView {
  return view instanceof PdfReaderView;
}

type SourceMount = Pick<SourceMountRequest, "restored" | "subpath">;

const RESTORE: SourceMount = { restored: true, subpath: null };

const STATUS =
  "zpr-root zpr:pointer-events-none zpr:absolute zpr:inset-0 zpr:z-20 zpr:flex zpr:items-center zpr:justify-center zpr:p-4";
const STATUS_CARD =
  "zpr:pointer-events-auto zpr:flex zpr:flex-col zpr:items-center zpr:gap-2 zpr:rounded-md zpr:bg-popup zpr:p-4 zpr:text-center zpr:text-sm zpr:text-foreground zpr:shadow-md";

export abstract class PdfSourceView extends ItemView {
  declare titleEl: HTMLElement;
  #phase: SourcePhase | null = null;
  #mounted: Mounted | null = null;
  #reads: WatchedReads | null = null;
  #resolving: AbortController | null = null;
  #waiting: (() => void) | null = null;
  #status: HTMLElement | null = null;

  constructor(leaf: WorkspaceLeaf) {
    super(leaf);
    this.scope = new Scope(this.app.scope);
    bindReaderKeys(this.scope, () => this.reader);
  }

  protected abstract readerLayer(): ReaderLayer;

  get reader(): PdfReader | null {
    return this.#mounted?.reader ?? null;
  }

  override getIcon(): string {
    return this.readerLayer().icon;
  }

  override getDisplayText(): string {
    const phase = this.#phase;
    if (!phase || phase.kind === "unreadable")
      return this.readerLayer().displayName;
    return phase.kind === "shown" ? phase.source.name : phase.saved.name;
  }

  override onload(): void {
    super.onload();
    this.register(
      this.containerEl.onWindowMigrated(() => this.reader?.windowMigrated()),
    );
  }

  override getState(): Record<string, unknown> {
    const state = super.getState();
    const phase = this.#phase;
    const saved =
      phase?.kind === "shown"
        ? savedOf(phase.source)
        : phase && "saved" in phase
          ? phase.saved
          : null;
    return saved ? { ...state, source: saved } : state;
  }

  override async setState(
    state: unknown,
    result: ClosingViewStateResult,
  ): Promise<void> {
    await super.setState(state, result);
    const offered = this.readerLayer().claimSource(this.leaf);
    if (offered) {
      const source = parseSource(offered, null);
      if (source) this.#show(source, { restored: false, subpath: null });
      else this.#unreadable();
    } else if (!this.#phase) {
      const saved = parseSavedSource(state);
      if (saved) this.#restore(saved, RESTORE);
      else if (namesSource(state)) this.#unreadable();
    }
    if (!this.#phase) result.close = true;
  }

  override setEphemeralState(state: unknown): void {
    super.setEphemeralState(state);
    const reader = this.reader;
    if (!reader) return;
    const { subpath, focus } = ephemeral(state);
    if (subpath !== null) void reader.navigate(subpath);
    if (focus)
      focusWhenReady(reader, { from: this.containerEl.doc.activeElement });
  }

  showSearch(): void {
    this.reader?.set({ find: { open: true } });
  }

  override onPaneMenu(menu: Menu, source: string): void {
    super.onPaneMenu(menu, source);
    const reader = this.reader;
    if (reader) addDisplayItems(menu, reader, this.readerLayer().t);
  }

  protected override async onClose(): Promise<void> {
    this.#cancel();
    this.#release();
    this.#setPhase(null);
    await super.onClose();
  }

  #show(source: DocumentSource, options: SourceMount): void {
    this.#cancel();
    this.#release();
    const reads =
      source.kind === "ranged"
        ? watchReads(source, {
            stalled: (stall) => this.#stalled(reads, stall),
            changed: () => this.#changed(reads),
          })
        : null;
    const mounted = this.readerLayer().mountSource({
      element: this.contentEl,
      source: reads?.source ?? source,
      view: this,
      ...options,
    });
    this.#mounted = mounted;
    this.#reads = mounted && reads;
    this.#setPhase(mounted && { kind: "shown", source, stall: null });
  }

  #unreadable(): void {
    this.#cancel();
    this.#release();
    this.#setPhase({ kind: "unreadable" });
  }

  #restore(saved: SavedSource, options: SourceMount): void {
    const layer = this.readerLayer();
    const resolver = layer.resolverOf(saved.owner);
    if (resolver) {
      this.#resolve(saved, resolver, options);
      return;
    }
    this.#cancel();
    this.#setPhase({ kind: "waiting", saved });
    this.#waiting = layer.onResolvers(() => {
      const added = layer.resolverOf(saved.owner);
      if (added) this.#resolve(saved, added, options);
    });
  }

  #resolve(
    saved: SavedSource,
    resolver: SourceResolver,
    options: SourceMount,
  ): void {
    this.#cancel();
    const resolving = new AbortController();
    this.#resolving = resolving;
    this.#setPhase({ kind: "resolving", saved });
    void askResolver(resolver, saved, resolving.signal).then((answer) => {
      if (this.#resolving !== resolving) return;
      this.#resolving = null;
      if (answer.kind === "source") {
        this.#show(answer.source, options);
        return;
      }
      this.#release();
      this.#setPhase({ kind: "refused", saved, message: answer.message });
    });
  }

  #stalled(reads: WatchedReads | null, stall: ReadStall | null): void {
    const phase = this.#phase;
    if (reads !== this.#reads || phase?.kind !== "shown") return;
    this.#setPhase({ ...phase, stall });
  }

  #changed(reads: WatchedReads | null): void {
    const phase = this.#phase;
    if (reads !== this.#reads || phase?.kind !== "shown") return;
    const saved = savedOf(phase.source);
    const resolver = saved && this.readerLayer().resolverOf(saved.owner);
    if (!saved || !resolver) {
      this.#setPhase({ ...phase, stall: "changed" });
      return;
    }
    this.#resolve(saved, resolver, this.#here());
  }

  #here(): SourceMount {
    return {
      restored: true,
      subpath: this.reader?.position()?.subpath ?? null,
    };
  }

  #retry(): void {
    const phase = this.#phase;
    if (phase?.kind === "refused") {
      this.#restore(phase.saved, RESTORE);
      return;
    }
    if (phase?.kind !== "shown" || phase.stall === null) return;
    if (phase.stall === "changed") {
      const saved = savedOf(phase.source);
      if (saved) this.#restore(saved, this.#here());
      return;
    }
    this.#setPhase({ ...phase, stall: null });
    this.#reads?.retry();
  }

  #setPhase(phase: SourcePhase | null): void {
    this.#phase = phase;
    this.titleEl.setText(this.getDisplayText());
    this.#status?.remove();
    this.#status = null;
    const status = sourceStatus(phase);
    if (!status) return;
    const { t } = this.readerLayer();
    const element = this.contentEl.createDiv({
      cls: STATUS,
      attr: {
        role: status.retry ? "alert" : "status",
        "data-zpr-part": "source-status",
        "data-phase": status.phase,
        ...(status.reason ? { "data-reason": status.reason } : {}),
      },
    });
    const card = element.createDiv({ cls: STATUS_CARD });
    card.createEl("p", {
      text:
        "key" in status.text
          ? t(status.text.key, status.text.vars)
          : status.text.message,
    });
    if (status.retry) {
      card
        .createEl("button", { text: t("pdf_reader_source_retry") })
        .addEventListener("click", () => this.#retry());
    }
    this.#status = element;
  }

  #cancel(): void {
    this.#resolving?.abort();
    this.#resolving = null;
    this.#waiting?.();
    this.#waiting = null;
  }

  #release(): void {
    const mounted = this.#mounted;
    this.#mounted = null;
    this.#reads = null;
    mounted?.[Symbol.dispose]();
  }
}

export function sourceViewCreator(
  layer: ReaderLayer,
  viewType: string,
): (leaf: WorkspaceLeaf) => PdfSourceView {
  class LayerSourceView extends PdfSourceView {
    protected override readerLayer(): ReaderLayer {
      return layer;
    }

    override getViewType(): string {
      return viewType;
    }
  }
  return (leaf) => new LayerSourceView(leaf);
}
