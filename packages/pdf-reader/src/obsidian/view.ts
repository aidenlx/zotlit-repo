import type { DisplayOption, PdfReader, ReaderPlace } from "#/core/index.ts";
import type {
  Mounted,
  MountRequest,
  ReaderLayer,
  ReaderMounts,
} from "#/obsidian/layer.ts";
import type {
  Menu,
  TFile,
  ViewStateResult,
  Workspace,
  WorkspaceLeaf,
} from "obsidian";
import { EditableFileView, Scope } from "obsidian";

import { readPlace } from "#/core/persist/position.ts";
import { fileOf, keptOf, keptValues } from "#/obsidian/kept.ts";
import { bindReaderKeys } from "#/obsidian/keys.ts";

interface PendingMount {
  readonly file: TFile;
  readonly restored: boolean;
  readonly win: Window;
  at: Pick<MountRequest, "subpath" | "place"> | null;
  focus: FocusRequest | null;
  mounts: ReaderMounts | null;
  timer: number;
}

interface FocusRequest {
  readonly from: Element | null;
}

export function ephemeral(
  state: unknown,
  workspace: Workspace,
): {
  readonly subpath: string | null;
  readonly place: ReaderPlace | null;
  readonly focus: boolean;
} {
  if (typeof state !== "object" || state === null) {
    return { subpath: null, place: null, focus: false };
  }
  const { subpath, place: raw, focus } = state as Record<string, unknown>;
  const place = readPlace(raw);
  if (place) void workspace.requestSaveLayout();
  return {
    subpath:
      typeof subpath === "string" && subpath !== ""
        ? subpath
        : place
          ? `#page=${place.pageIndex + 1}`
          : null,
    place,
    focus: focus === true,
  };
}

export function goToState(
  reader: PdfReader,
  { subpath, place }: Pick<ReturnType<typeof ephemeral>, "subpath" | "place">,
): void {
  if (place) void reader.navigate({ place }, "history");
  else if (subpath !== null) void reader.navigate(subpath, "link");
}

export function returnState(
  state: Record<string, unknown>,
  reader: PdfReader | null,
): Record<string, unknown> {
  const position = reader?.position();
  return position
    ? { ...state, subpath: position.subpath, place: position.place }
    : state;
}

export function focusWhenReady(reader: PdfReader, request: FocusRequest): void {
  void reader.whenReady().then((document) => {
    if (document && reader.root.ownerDocument.activeElement === request.from)
      reader.focus();
  });
}

export function addDisplayItems(menu: Menu, reader: PdfReader): void {
  const add = (
    entry: Pick<DisplayOption, "label" | "checked"> & {
      readonly icon?: string;
    },
    onClick: () => void,
  ) =>
    menu.addItem((item) => {
      item
        .setSection("view")
        .setTitle(entry.label)
        .setChecked(entry.checked)
        .onClick(onClick);
      if (entry.icon !== undefined) item.setIcon(entry.icon);
    });
  for (const row of reader.displayRows()) {
    if (row.kind === "choice")
      for (const option of row.options) add(option, option.choose);
    if (row.kind === "toggle")
      add({ ...row, checked: row.value }, () => row.set(!row.value));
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
    const { win } = this.containerEl;
    const pending: PendingMount = {
      file,
      restored:
        this.readerLayer().claimRestored(this.leaf) ||
        !this.app.workspace.layoutReady,
      win,
      at: null,
      focus: null,
      mounts: null,
      timer: 0,
    };
    this.#pending = pending;
    pending.mounts = await this.readerLayer().mounts();
    if (this.#pending !== pending) return;
    if (pending.at) this.#mount();
    else pending.timer = win.setTimeout(() => this.#mount(), 0);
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
    const { subpath, place, focus } = ephemeral(state, this.app.workspace);
    const request = focus ? { from: this.containerEl.doc.activeElement } : null;
    const pending = this.#pending;
    if (pending) {
      pending.focus ??= request;
      if (subpath === null) return;
      pending.at = { subpath, place };
      this.#mount();
      return;
    }
    const reader = this.reader;
    if (!reader) return;
    goToState(reader, { subpath, place });
    if (request) focusWhenReady(reader, request);
  }

  override getEphemeralState(): Record<string, unknown> {
    return returnState(super.getEphemeralState(), this.reader);
  }

  override async onUnloadFile(file: TFile): Promise<void> {
    this.#release();
    await super.onUnloadFile(file);
  }

  /** Obsidian calls it for its command `editor:open-search`. */
  showSearch(): void {
    this.reader?.command("find");
  }

  override onPaneMenu(menu: Menu, source: string): void {
    super.onPaneMenu(menu, source);
    const reader = this.reader;
    if (reader) addDisplayItems(menu, reader);
  }

  #mount(): void {
    const pending = this.#pending;
    if (!pending?.mounts) return;
    this.#pending = null;
    pending.win.clearTimeout(pending.timer);
    this.#mounted = pending.mounts.mount({
      element: this.contentEl,
      kind: "view",
      file: pending.file,
      view: this,
      component: this,
      sourcePath: null,
      restored: pending.restored,
      kept: this.#keptValues,
      ...(pending.at ?? { subpath: null }),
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
