import type {
  BlockSnapshot,
  IndexedNote,
} from "#obsidian/query-view/block-write.ts";
import { EditorView } from "@codemirror/view";
import type {
  HoverParent,
  MarkdownPostProcessorContext,
  Plugin,
  TFile,
} from "obsidian";
import { MarkdownRenderChild } from "obsidian";

import { BaseNotice } from "@zotlit/obsidian-kit/notice.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { NoteQueryHost } from "./note-host.ts";
import { inPreview, renderPreviewPlaceholder } from "./preview-placeholder.ts";
import { QueryFileText } from "./query-file-text.ts";
import type { QueryViewDeps } from "./view.tsx";

import {
  parseQueryFile,
  QUERY_FILE_EXTENSION,
} from "#core/query-view/query-file.ts";
import {
  BlockPane,
  codeStartsLine,
  indentAs,
  partialEmbedOf,
  withBlockEdit,
  replaceInNote,
  saveNote,
  snapshotOf,
} from "#obsidian/query-view/block-write.ts";

const IN_QUERY_VIEW = ".zt-query-view";
const IN_COMMENT = ".zt-annot-comment";

type QueryBlockPlugin = Pick<
  Plugin,
  | "registerEditorExtension"
  | "registerEvent"
  | "registerMarkdownCodeBlockProcessor"
>;

export function registerQueryBlock(
  plugin: QueryBlockPlugin,
  deps: QueryViewDeps,
): void {
  const previews = new Set<HoverParent>();
  plugin.registerEvent(
    deps.app.workspace.on("hover-link", ({ hoverParent }) => {
      for (const pane of previews)
        if (pane.hoverPopover === null) previews.delete(pane);
      previews.add(hoverParent);
    }),
  );
  plugin.registerEditorExtension(
    EditorView.updateListener.of(({ view, docChanged }) => {
      const mounted = widgets.get(view.scrollDOM);
      if (mounted) for (const block of mounted) block.editorUpdated(docChanged);
    }),
  );
  plugin.registerMarkdownCodeBlockProcessor(
    QUERY_FILE_EXTENSION,
    (source, el, ctx) => {
      const block = new QueryBlock(el, deps, {
        ctx,
        source,
        previews,
      });
      ctx.addChild(block);
      return block.shown;
    },
  );
}

interface BlockCommit {
  note: TFile;
  text: string;
  section: BlockSnapshot;
  link: string | null;
  view: string | null;
  filterOpen: boolean;
}

const widgets = new WeakMap<HTMLElement, Set<QueryBlock>>();
const commits = new WeakMap<HTMLElement, BlockCommit>();

class QueryBlock extends MarkdownRenderChild {
  readonly #deps: QueryViewDeps;
  readonly #ctx: MarkdownPostProcessorContext;
  readonly #pane: BlockPane;
  readonly #previews: Iterable<HoverParent>;
  #source: string;
  #line: number | undefined;
  #expected: string | undefined;
  #host: NoteQueryHost | null = null;
  #note: TFile | null = null;
  /** False when Obsidian writes nothing and gives no error. */
  #writable = true;
  /** What `#canSave` last took from the pane, because the block can save after it leaves. */
  #snapshot: BlockSnapshot | "unsure" | null = null;
  /** The newest first, and the one before it: Obsidian draws an embed again some milliseconds after it indexes the note, and a click can come between the two. */
  #indexed: readonly IndexedNote[] = [];
  readonly #leaving = new AbortController();

  constructor(
    el: HTMLElement,
    deps: QueryViewDeps,
    {
      ctx,
      source,
      previews,
    }: {
      ctx: MarkdownPostProcessorContext;
      source: string;
      previews: Iterable<HoverParent>;
    },
  ) {
    super(el);
    this.#deps = deps;
    this.#ctx = ctx;
    this.#pane = new BlockPane(deps.app, { ctx, el });
    this.#source = source;
    this.#previews = previews;
  }

  override onload(): void {
    if (this.containerEl.closest(IN_QUERY_VIEW) !== null) {
      this.containerEl.createEl("pre").createEl("code", { text: this.#source });
      return;
    }
    if (inPreview(this.containerEl)) {
      renderPreviewPlaceholder(this.containerEl, {
        name: null,
        file: parseQueryFile(this.#source),
      });
      return;
    }
    const sourcePath = this.#ctx.sourcePath;
    this.#note = this.#deps.app.vault.getFileByPath(sourcePath);
    const section = this.#ctx.getSectionInfo(this.containerEl);
    if (!partialEmbedOf(this.#ctx)) this.#expected = section?.text;
    if (section) this.#writable = codeStartsLine(section, this.#source);
    const text = new QueryFileText({
      write: (file) => this.#save(file),
      canWrite: () => this.#canSave(),
      // The user was told that nothing is saved. Obsidian draws the block again right after, and the close of this one flushes it.
      failsForGood: true,
    });
    if (this.#note) this.#followIndex(this.#note, text);
    this.register(this.#deps.files.saveAtQuit(text).release);
    const host = new NoteQueryHost(this.#deps, {
      el: this.containerEl,
      sourcePath: () => sourcePath,
      storage: { text, textInNote: true },
      view: this.#source,
    });
    const pane = this.#ctx.containerEl;
    if (pane && section) {
      this.#line = section.lineStart;
      const mounted = widgets.get(pane) ?? new Set<QueryBlock>();
      widgets.set(pane, mounted);
      mounted.add(this);
      this.register(() => mounted.delete(this));
    }
    const commit = pane && commits.get(pane);
    if (pane && commit) {
      commits.delete(pane);
      if (
        commit.note === this.#note &&
        commit.link === this.#link &&
        commit.section.lineStart === section?.lineStart &&
        commit.section.text === section.text
      ) {
        host.selectView(commit.view);
        host.filterOpen = commit.filterOpen;
      }
    }
    this.addChild(host);
    host.setText(this.#source);
    this.#host = host;
  }

  editorUpdated(docChanged: boolean): void {
    const section = this.#ctx.getSectionInfo(this.containerEl);
    if (!section) return;
    if (docChanged) this.#expected = section.text;
    if (section.lineStart === this.#line) return;
    this.#line = section.lineStart;
    this.#host?.resetBlock(this.#source);
  }

  /** An embed of a part of the note draws it from these texts too. */
  #followIndex(note: TFile, storage: QueryFileText): void {
    const { metadataCache, vault } = this.#deps.app;
    this.registerEvent(
      metadataCache.on("changed", (changed, text, cache) => {
        if (changed !== note) return;
        if (this.#expected !== undefined && text !== this.#expected) {
          const pane = this.#ctx.containerEl;
          if (pane && commits.get(pane)?.text !== text) commits.delete(pane);
          if (!storage.hasUnsavedText) this.#host?.resetBlock(this.#source);
        }
        this.#expected = text;
        this.#indexed = [{ text, cache }, ...this.#indexed.slice(0, 1)];
      }),
    );
    void vault.cachedRead(note).then((text) => {
      if (this.#indexed.length > 0) return;
      this.#expected ??= text;
      this.#indexed = [{ text, cache: metadataCache.getFileCache(note) }];
    });
  }

  override unload(): void {
    this.#leaving.abort();
    super.unload();
  }

  get #link(): string | null {
    return partialEmbedOf(this.#ctx)?.getAttribute("src") ?? null;
  }

  get shown(): Promise<void> {
    return this.#host?.shown() ?? Promise.resolve();
  }

  #canSave(): boolean {
    if (this.#leaving.signal.aborted) return this.#snapshot !== null;
    const el = this.containerEl;
    if (!this.#writable || el.closest(IN_COMMENT) !== null) return false;
    const block = { ctx: this.#ctx, el };
    const source = { app: this.#deps.app, previews: this.#previews };
    const snapshot = snapshotOf(source, block, this.#indexed);
    if (snapshot !== null) this.#snapshot = snapshot;
    return snapshot !== null;
  }

  async #save(file: string): Promise<void> {
    const previous = this.#source;
    const text = indentAs(previous, file.replace(/\n$/, ""));
    if (text === previous) return;
    this.#source = text;
    this.#host?.showsAs(text);
    const { app } = this.#deps;
    const { sourcePath } = this.#ctx;
    const edit = { previous, next: text };
    const pane = this.#ctx.containerEl;
    let inPane = false;
    try {
      if (!this.#note || app.vault.getFileByPath(sourcePath) !== this.#note)
        throw new Error("The source note has changed");
      const snapshot = this.#snapshot;
      if (snapshot !== null && snapshot !== "unsure")
        this.#expected = withBlockEdit(snapshot.text, snapshot, edit);
      inPane =
        !this.#leaving.signal.aborted &&
        !pane?.closest(".markdown-embed") &&
        (await this.#pane.tryWrite(edit, this.#leaving.signal));
      if (inPane) await saveNote(app, sourcePath, this.#pane.editor);
      else {
        const section = this.#ctx.getSectionInfo(this.containerEl);
        if (
          pane &&
          section &&
          this.#host &&
          this.#expected !== undefined &&
          !this.#leaving.signal.aborted
        ) {
          commits.set(pane, {
            note: this.#note,
            text: this.#expected,
            link: this.#link,
            section: {
              lineStart: section.lineStart,
              text: withBlockEdit(section.text, section, edit),
            },
            view: this.#host.viewName,
            filterOpen: this.#host.filterOpen,
          });
        }
        await replaceInNote(app, { sourcePath, snapshot }, edit);
      }
    } catch (error) {
      if (pane) commits.delete(pane);
      if (!inPane) this.#source = previous;
      new BaseNotice(m.query_block_save_failed());
      throw error;
    }
  }
}
