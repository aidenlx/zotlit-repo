import type { DocumentSource, PdfReader } from "#/core/index.ts";
import type { MountedSource, ReaderLayer } from "#/obsidian/layer.ts";
import type { ClosingViewStateResult } from "#/obsidian/private.ts";
import type { WatchedReads } from "#/obsidian/source-reads.ts";
import type {
  FirstPageLoad,
  SourceEvent,
  SourceMount,
  SourcePhase,
  SourceStatus,
} from "#/obsidian/source-state.ts";
import type { Menu, WorkspaceLeaf } from "obsidian";
import { ItemView, Scope } from "obsidian";

import type { SourceResolver } from "@zotlit/reader-api";

import { bindReaderKeys } from "#/obsidian/keys.ts";
import { watchReads } from "#/obsidian/source-reads.ts";
import {
  askResolver,
  loadTrace,
  logSource,
  savedOfPhase,
  shownPhase,
  sourceStatus,
  sourceStep,
  sourceTitle,
  switchesSource,
} from "#/obsidian/source-state.ts";
import {
  addDisplayItems,
  ephemeral,
  focusWhenReady,
  returnState,
} from "#/obsidian/view.ts";

const STATUS =
  "zpr-root zpr:pointer-events-none zpr:absolute zpr:inset-0 zpr:z-20 zpr:flex zpr:items-center zpr:justify-center zpr:p-4";
export const LOADING_SHOWN_AFTER_MS = 150;

const STATUS_CARD =
  "zpr:pointer-events-auto zpr:flex zpr:flex-col zpr:items-center zpr:gap-2 zpr:rounded-md zpr:bg-popup zpr:p-4 zpr:text-center zpr:text-sm zpr:text-foreground zpr:shadow-md";

export abstract class PdfSourceView extends ItemView {
  declare titleEl: HTMLElement;
  #phase: SourcePhase | null = null;
  #mounted: MountedSource | null = null;
  #reads: WatchedReads | null = null;
  #resolving: AbortController | null = null;
  #answered: AbortController | null = null;
  #waiting: (() => void) | null = null;
  #status: HTMLElement | null = null;
  #statusShape: string | null = null;
  #statusLines: {
    readonly text: HTMLElement;
    readonly detail: HTMLElement;
  } | null = null;
  #revealing: ReturnType<typeof setTimeout> | null = null;
  #unwatch: (() => void) | null = null;
  #drawn: (() => void) | null = null;
  #trace: ReturnType<typeof loadTrace> | null = null;

  constructor(leaf: WorkspaceLeaf) {
    super(leaf);
    this.navigation = true;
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
    return sourceTitle(this.#phase) ?? this.readerLayer().displayName;
  }

  override onload(): void {
    super.onload();
    this.register(
      this.containerEl.onWindowMigrated(() => this.reader?.windowMigrated()),
    );
  }

  override getState(): Record<string, unknown> {
    const state = super.getState();
    const saved = savedOfPhase(this.#phase);
    return saved ? { ...state, source: saved } : state;
  }

  override async setState(
    state: unknown,
    result: ClosingViewStateResult,
  ): Promise<void> {
    await super.setState(state, result);
    const offer = this.readerLayer().claimSource(this.leaf);
    const event: SourceEvent =
      offer === null
        ? { kind: "opened", state }
        : offer.kind === "source"
          ? { kind: "offered", value: offer.value, subpath: offer.subpath }
          : { kind: "pending", saved: offer.saved, subpath: offer.subpath };
    if (switchesSource(this.#phase, event)) {
      result.history = true;
      this.#dispatch({ kind: "closed" });
    }
    this.#dispatch(event);
    if (!this.#phase) result.close = true;
  }

  override getEphemeralState(): Record<string, unknown> {
    return returnState(super.getEphemeralState(), this.reader);
  }

  override setEphemeralState(state: unknown): void {
    super.setEphemeralState(state);
    const { subpath, place, focus } = ephemeral(state);
    const reader = this.reader;
    if (!reader) {
      if (subpath !== null) this.#dispatch({ kind: "aimed", subpath, place });
      return;
    }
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
    this.#dispatch({ kind: "closed" });
    await super.onClose();
  }

  #dispatch(event: SourceEvent): void {
    const layer = this.readerLayer();
    const step = sourceStep(this.#phase, event, (owner) =>
      layer.resolverOf(owner),
    );
    logSource(layer, "A source view took a step", {
      event: event.kind,
      from: this.#phase?.kind ?? null,
      step: step.kind,
    });
    (this.#trace ??= loadTrace(layer))(event, this.#phase);
    switch (step.kind) {
      case "stay":
        return;
      case "show":
        this.#show(step.source, step.mount, step.load);
        return;
      case "wait":
        this.#cancel();
        this.#setPhase(step.phase);
        this.#waiting = layer.onResolvers(() =>
          this.#dispatch({ kind: "resolver-added" }),
        );
        return;
      case "ask":
        this.#cancel();
        this.#ask(step.resolver, step.phase);
        return;
      case "end":
        this.#cancel();
        this.#release();
        this.#setPhase(step.phase);
        return;
      case "mark":
        this.#setPhase(step.phase);
        return;
      case "reread":
        this.#setPhase(step.phase);
        this.#reads?.retry();
        return;
    }
  }

  #show(
    source: DocumentSource,
    mount: SourceMount,
    beforeFirstPage: FirstPageLoad,
  ): void {
    this.#cancel();
    this.#release();
    const corrupt = () =>
      this.#dispatch({
        kind: "corrupt",
        message: this.readerLayer().t("pdf_reader_source_corrupt"),
      });
    const reads =
      source.kind === "ranged"
        ? watchReads(
            source,
            {
              stalled: (stall) => {
                if (reads === this.#reads)
                  this.#dispatch({ kind: "stalled", stall });
              },
              changed: (digestMismatch) => {
                if (reads !== this.#reads) return;
                if (digestMismatch) return corrupt();
                this.#dispatch({
                  kind: "changed",
                  reopenAt: this.#reopenAt(),
                });
              },
              received: (bytes) => {
                if (reads === this.#reads)
                  this.#dispatch({ kind: "received", bytes });
              },
            },
            this.readerLayer(),
          )
        : null;
    const mounted = this.readerLayer().mountSource({
      element: this.contentEl,
      source: reads?.source ?? source,
      view: this,
      ...mount,
    });
    this.#mounted = mounted;
    this.#reads = mounted && reads;
    if (mounted && source.kind === "ranged")
      this.#unwatch = source.onInvalidated?.(corrupt) ?? null;
    this.#drawn = mounted && this.#whenDrawn(mounted.reader);
    this.#setPhase(mounted && shownPhase(source, beforeFirstPage));
  }

  #whenDrawn(reader: PdfReader): () => void {
    const stops: (() => void)[] = [];
    const drawn = () => {
      for (const stop of stops.splice(0)) stop();
      if (this.reader === reader) this.#dispatch({ kind: "drawn" });
    };
    stops.push(
      reader.on("page-rendered", drawn),
      reader.state.subscribe(({ status }) => {
        if (status === "failed" || status === "password") drawn();
      }),
    );
    return () => {
      for (const stop of stops.splice(0)) stop();
    };
  }

  #ask(
    resolver: SourceResolver,
    phase: Extract<SourcePhase, { readonly kind: "resolving" }>,
  ): void {
    const resolving = new AbortController();
    this.#resolving = resolving;
    this.#answered = null;
    this.#setPhase(phase);
    void askResolver(resolver, phase.saved, {
      signal: resolving.signal,
      log: this.readerLayer().log,
      progress: (progress) => {
        if (this.#resolving === resolving || this.#answered === resolving)
          this.#dispatch({ kind: "progress", progress });
      },
    }).then((answer) => {
      if (this.#resolving !== resolving) {
        logSource(this.readerLayer(), "A source view dropped a late answer", {
          owner: phase.saved.owner,
        });
        return;
      }
      this.#resolving = null;
      this.#dispatch({ kind: "answered", answer });
      if (this.#phase?.kind === "shown") this.#answered = resolving;
    });
  }

  #stop(): void {
    const saved = savedOfPhase(this.#phase);
    const resolver = saved && this.readerLayer().resolverOf(saved.owner);
    if (!saved || !resolver?.stop) {
      this.leaf.detach();
      return;
    }
    try {
      resolver.stop(saved.key, this);
    } catch (error) {
      this.readerLayer().report(error, { phase: "stop" });
      this.leaf.detach();
    }
  }

  #reopenAt(): SourceMount {
    const position = this.reader?.position();
    return {
      restored: true,
      subpath: position?.subpath ?? null,
      place: position?.place ?? null,
    };
  }

  #setPhase(phase: SourcePhase | null): void {
    this.#phase = phase;
    this.titleEl.setText(this.getDisplayText());
    const status = sourceStatus(phase);
    this.#mounted?.setLoading(status?.stop ?? false);
    const shape =
      status &&
      [status.phase, status.reason, status.retry, status.stop].join(":");
    if (shape === null || shape !== this.#statusShape) this.#clearStatus();
    if (!status) return;
    const { t } = this.readerLayer();
    const text = (value: NonNullable<SourceStatus["detail"]>) =>
      "key" in value ? t(value.key, value.vars) : value.message;
    const lines = this.#statusLines ?? this.#renderStatus(status, shape);
    lines.text.setText(text(status.text));
    lines.detail.setText(status.detail ? text(status.detail) : "");
    lines.detail.hidden = status.detail === null;
  }

  #renderStatus(
    status: SourceStatus,
    shape: string | null,
  ): { readonly text: HTMLElement; readonly detail: HTMLElement } {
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
    const lines = {
      text: card.createEl("p"),
      detail: card.createEl("p", {
        cls: "zpr:text-xs zpr:text-muted-foreground zpr:tabular-nums",
        attr: { "data-zpr-part": "source-received" },
      }),
    };
    if (status.stop) {
      card
        .createEl("button", { text: t("pdf_reader_source_stop") })
        .addEventListener("click", () => this.#stop());
      element.hidden = true;
      this.#revealing = setTimeout(() => {
        element.hidden = false;
      }, LOADING_SHOWN_AFTER_MS);
    }
    if (status.retry) {
      card
        .createEl("button", { text: t("pdf_reader_source_retry") })
        .addEventListener("click", () =>
          this.#dispatch({ kind: "retry", reopenAt: this.#reopenAt() }),
        );
    }
    this.#status = element;
    this.#statusShape = shape;
    this.#statusLines = lines;
    return lines;
  }

  #clearStatus(): void {
    if (this.#revealing !== null) clearTimeout(this.#revealing);
    this.#revealing = null;
    this.#status?.remove();
    this.#status = null;
    this.#statusShape = null;
    this.#statusLines = null;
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
    this.#answered = null;
    this.#reads = null;
    this.#unwatch?.();
    this.#unwatch = null;
    this.#drawn?.();
    this.#drawn = null;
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
