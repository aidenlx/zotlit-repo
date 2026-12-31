import type { HeadlessDocument, PdfReader, SurfaceKind } from "#/core/index.ts";
import type { ReaderStringKey } from "#/generated/strings.ts";
import type { Mounted, ReaderLayer } from "#/obsidian/layer.ts";
import type { EmbedContext } from "#/obsidian/private.ts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { TFile } from "obsidian";
import { Component, Menu, setIcon, setTooltip } from "obsidian";

import { acquireDocument } from "#/core/engine/acquire.ts";
import { PdfLoadError } from "#/core/engine/error.ts";
import { renderPage } from "#/core/engine/render.ts";
import { readerServices, reportFailure } from "#/core/internal/scheduler.ts";
import { parseSubpath } from "#/core/subpath/parse.ts";
import { showBelow } from "#/obsidian/host.ts";
import { keptValues } from "#/obsidian/kept.ts";

const isPdfLoadError = Schema.is(PdfLoadError);

const STATIC_SCALE = 2;

const STATIC_EMBED_FAILURES: Partial<
  Record<PdfLoadError["reason"], ReaderStringKey>
> = {
  "too-large": "pdf_reader_error_too_large",
  "in-icloud": "pdf_reader_error_in_icloud",
};

function kindOf(context: EmbedContext): SurfaceKind {
  if (context.displayMode === true) return "static";
  if (context.containerEl.parentElement?.hasClass("hover-popover")) {
    return "hover";
  }
  if (context.containerEl.hasClass("canvas-node-content")) return "canvas";
  return "embed";
}

export class PdfEmbed extends Component {
  readonly #layer: ReaderLayer;
  readonly #context: EmbedContext;
  readonly #file: TFile;
  readonly #subpath: string;
  readonly kind: SurfaceKind;
  readonly #stopped = new AbortController();
  #mounted: Mounted | null = null;

  constructor(embed: {
    readonly layer: ReaderLayer;
    readonly context: EmbedContext;
    readonly file: TFile;
    readonly subpath: string;
  }) {
    super();
    this.#layer = embed.layer;
    this.#context = embed.context;
    this.#file = embed.file;
    this.#subpath = embed.subpath;
    this.kind = kindOf(embed.context);
    embed.context.containerEl.addClass("pdf-embed");
  }

  get reader(): PdfReader | null {
    return this.#mounted?.reader ?? null;
  }

  async loadFile(): Promise<void> {
    if (this.#mounted || this.#stopped.signal.aborted) return;
    if (this.kind === "static") {
      await this.#paintStatic();
      return;
    }
    const { mount } = await this.#layer.mounts();
    if (this.#stopped.signal.aborted) return;
    const { containerEl, sourcePath } = this.#context;
    const mounted = mount({
      element: containerEl,
      kind: this.kind,
      file: this.#file,
      view: null,
      component: this,
      sourcePath,
      restored: false,
      kept: keptValues(new Map(), () => {}),
      subpath: this.#subpath === "" ? null : this.#subpath,
    });
    if (!mounted) return;
    this.#mounted = mounted;
    const { reader } = mounted;
    this.register(
      containerEl.onWindowMigrated(() => this.reader?.windowMigrated()),
    );
    reader.set({ sidebar: { open: false } });
    if (this.kind === "embed") {
      reader.root.addClass("interactive-child");
      this.#addMoreButton(reader);
      this.#fitHeight(reader);
    } else if (this.kind === "canvas") {
      reader.container.addEventListener("pointerdown", (event) => {
        const target = event.targetNode;
        if (!(target instanceof HTMLElement)) return;
        const layer = target.closest(".textLayer");
        if (layer && layer !== target) event.stopPropagation();
      });
    }
  }

  override onunload(): void {
    this.#stopped.abort();
    const mounted = this.#mounted;
    this.#mounted = null;
    mounted?.[Symbol.dispose]();
  }

  #fitHeight(reader: PdfReader): void {
    const { height } = parseSubpath(this.#subpath);
    const { containerEl } = this.#context;
    const apply = () => {
      const content =
        height !== null && height > 0
          ? height
          : reader.pageAt(reader.state.get().pageIndex)?.viewport.height;
      if (content === undefined) return;
      containerEl.style.setProperty("--zpr-embed-height", `${content}px`);
      containerEl.addClass("zpr-fit-height");
    };
    apply();
    reader.state.subscribe((state, previous) => {
      if (
        state.scale !== previous.scale ||
        state.pageIndex !== previous.pageIndex
      ) {
        apply();
      }
    });
    reader.on("ready", apply);
  }

  #addMoreButton(reader: PdfReader): void {
    const { app, linktext, sourcePath } = this.#context;
    const { t } = this.#layer;
    const button = reader
      .slot("toolbar-end")
      .createDiv({ cls: "clickable-icon" });
    setTooltip(button, t("pdf_reader_embed_more_options"));
    setIcon(button, "lucide-more-vertical");
    button.addEventListener("click", () => {
      const menu = new Menu();
      menu.addItem((item) =>
        item
          .setSection("open")
          .setTitle(t("pdf_reader_embed_open"))
          .setIcon("lucide-file-symlink")
          .onClick(() => {
            void app.workspace.openLinkText(linktext, sourcePath);
          }),
      );
      app.workspace.handleLinkContextMenu(menu, linktext, sourcePath);
      showBelow(menu, button);
    });
  }

  async #paintStatic(): Promise<void> {
    const { containerEl } = this.#context;
    const { engine, report } = this.#layer;
    const source = this.#layer.vaultSource(this.#file);
    containerEl.addClass("zpr-static");
    const draw = (document: HeadlessDocument) =>
      Effect.gen({ self: this }, function* () {
        const { page: wanted } = parseSubpath(this.#subpath);
        const last = document.proxy.numPages - 1;
        const pageIndex = Math.min(Math.max((wanted ?? 1) - 1, 0), last);
        const page = yield* Effect.promise(() => document.page(pageIndex));
        if (!page) return;
        const viewport = page.getViewport({ scale: STATIC_SCALE });
        const canvas = containerEl.doc.createElement("canvas");
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        yield* renderPage(page, { canvas, viewport });
        containerEl.createEl("img", {
          attr: { src: canvas.toDataURL(), alt: this.#file.basename },
        });
      });
    const failed = (error: unknown) => {
      const message = isPdfLoadError(error)
        ? STATIC_EMBED_FAILURES[error.reason]
        : undefined;
      if (message !== undefined) {
        containerEl.createDiv({
          cls: "zpr-static-message",
          text: this.#layer.t(message),
        });
        return;
      }
      report(error, { phase: "static" });
    };
    const paint = acquireDocument(
      async (signal) =>
        engine.load((await source.pick?.(signal, { large: false })) ?? source, {
          signal,
          ownerDocument: containerEl.doc,
        }),
      { disposeFailed: failed },
    ).pipe(Effect.flatMap(draw), Effect.scoped);
    await Effect.runPromiseExitWith(readerServices)(
      reportFailure(paint, failed),
      { signal: this.#stopped.signal },
    );
  }
}
