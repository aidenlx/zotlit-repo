import type { DocumentSource, PdfReader } from "#/core/index.ts";
import type { Mounted, ReaderLayer } from "#/obsidian/layer.ts";
import type { ClosingViewStateResult } from "#/obsidian/private.ts";
import type { WatchedReads } from "#/obsidian/source-reads.ts";
import type {
  SourceEvent,
  SourceMount,
  SourcePhase,
} from "#/obsidian/source-state.ts";
import * as Effect from "effect/Effect";
import type { Menu, WorkspaceLeaf } from "obsidian";
import { ItemView, Scope } from "obsidian";

import type { SourceResolver } from "@zotlit/reader-api";

import { logNow } from "#/core/internal/log.ts";
import { bindReaderKeys } from "#/obsidian/keys.ts";
import { watchReads } from "#/obsidian/source-reads.ts";
import {
  askResolver,
  savedOfPhase,
  sourceStatus,
  sourceStep,
  sourceTitle,
} from "#/obsidian/source-state.ts";
import { addDisplayItems, ephemeral, focusWhenReady } from "#/obsidian/view.ts";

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
    const offered = this.readerLayer().claimSource(this.leaf);
    this.#dispatch(
      offered ? { kind: "offered", value: offered } : { kind: "opened", state },
    );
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
    this.#dispatch({ kind: "closed" });
    await super.onClose();
  }

  #dispatch(event: SourceEvent): void {
    const layer = this.readerLayer();
    const step = sourceStep(this.#phase, event, (owner) =>
      layer.resolverOf(owner),
    );
    this.#record("A source view took a step", {
      event: event.kind,
      from: this.#phase?.kind ?? null,
      step: step.kind,
    });
    switch (step.kind) {
      case "stay":
        return;
      case "show":
        this.#show(step.source, step.mount);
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

  #show(source: DocumentSource, mount: SourceMount): void {
    this.#cancel();
    this.#release();
    const reads =
      source.kind === "ranged"
        ? watchReads(
            source,
            {
              stalled: (stall) => {
                if (reads === this.#reads)
                  this.#dispatch({ kind: "stalled", stall });
              },
              changed: () => {
                if (reads === this.#reads)
                  this.#dispatch({ kind: "changed", here: this.#here() });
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
    this.#setPhase(mounted && { kind: "shown", source, stall: null });
  }

  #ask(
    resolver: SourceResolver,
    phase: Extract<SourcePhase, { readonly kind: "resolving" }>,
  ): void {
    const resolving = new AbortController();
    this.#resolving = resolving;
    this.#setPhase(phase);
    void askResolver(resolver, phase.saved, {
      signal: resolving.signal,
      log: this.readerLayer().log,
    }).then((answer) => {
      if (this.#resolving !== resolving) {
        this.#record("A source view dropped a late answer", {
          owner: phase.saved.owner,
        });
        return;
      }
      this.#resolving = null;
      this.#dispatch({ kind: "answered", answer });
    });
  }

  #record(message: string, fields: Record<string, unknown>): void {
    logNow(
      this.readerLayer(),
      "source",
      Effect.logDebug(message).pipe(Effect.annotateLogs(fields)),
    );
  }

  #here(): SourceMount {
    return {
      restored: true,
      subpath: this.reader?.position()?.subpath ?? null,
    };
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
        .addEventListener("click", () =>
          this.#dispatch({ kind: "retry", here: this.#here() }),
        );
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
