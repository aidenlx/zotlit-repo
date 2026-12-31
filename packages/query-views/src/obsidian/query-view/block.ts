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
import { editorInfoField, MarkdownRenderChild } from "obsidian";

import { BaseNotice } from "@zotlit/obsidian-kit/notice.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import type { BlockSlot, SlottedBlock } from "./block-searches.ts";
import { blockPlace, BlockSearches, queryBlocks } from "./block-searches.ts";
import { NoteQueryHost } from "./note-host.ts";
import { inPreview, renderPreviewPlaceholder } from "./preview-placeholder.ts";
import { QueryFileText } from "./query-file-text.ts";
import type { QueryViewDeps } from "./view.tsx";
import { noticeLostSearch } from "./view.tsx";

import {
  parseQueryFile,
  QUERY_FILE_EXTENSION,
} from "#core/query-view/query-file.ts";
import {
  BlockPane,
  codeStartsLine,
  indentAs,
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
  const searches = new BlockSearches(noticeLostSearch);
  const { metadataCache, workspace } = deps.app;
  plugin.registerEvent(
    metadataCache.on("changed", (note, text) =>
      searches.follow(note, queryBlocks(text), { saved: true }),
    ),
  );
  const previews = new Set<HoverParent>();
  plugin.registerEvent(
    workspace.on("hover-link", ({ hoverParent }) => {
      for (const pane of previews)
        if (pane.hoverPopover === null) previews.delete(pane);
      previews.add(hoverParent);
    }),
  );
  // Obsidian gives the whole text of the note here before it saves the note. An editor can hold only a part of it, such as one table cell or one footnote.
  plugin.registerEvent(
    workspace.on("quick-preview", (note, text) =>
      searches.follow(note, queryBlocks(text)),
    ),
  );
  // An editor tells of its own pane only, which can get this text after the event above.
  plugin.registerEditorExtension(
    EditorView.updateListener.of(({ docChanged, state, view }) => {
      const pane = view.scrollDOM;
      const note = state.field(editorInfoField, false)?.file;
      if (docChanged && note)
        searches.follow(note, queryBlocks(state.doc.toString()), { pane });
      searches.dropMoved(pane);
    }),
  );
  plugin.registerMarkdownCodeBlockProcessor(
    QUERY_FILE_EXTENSION,
    (source, el, ctx) => {
      const block = new QueryBlock(el, deps, {
        ctx,
        source,
        searches,
        previews,
      });
      ctx.addChild(block);
      return block.shown;
    },
  );
}

class QueryBlock extends MarkdownRenderChild implements SlottedBlock {
  readonly #deps: QueryViewDeps;
  readonly #ctx: MarkdownPostProcessorContext;
  readonly #pane: BlockPane;
  readonly #searches: BlockSearches;
  readonly #previews: Iterable<HoverParent>;
  #source: string;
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
      searches,
      previews,
    }: {
      ctx: MarkdownPostProcessorContext;
      source: string;
      searches: BlockSearches;
      previews: Iterable<HoverParent>;
    },
  ) {
    super(el);
    this.#deps = deps;
    this.#ctx = ctx;
    this.#pane = new BlockPane(deps.app, { ctx, el });
    this.#source = source;
    this.#searches = searches;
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
    if (this.#note) this.#followIndex(this.#note);
    const section = this.#ctx.getSectionInfo(this.containerEl);
    if (section) this.#writable = codeStartsLine(section, this.#source);
    const text = new QueryFileText({
      write: (file) => this.#save(file),
      canWrite: () => this.#canSave(),
      // The user was told that nothing is saved. Obsidian draws the block again right after, and the close of this one flushes it.
      failsForGood: true,
    });
    this.register(this.#deps.files.saveAtQuit(text).release);
    const host = new NoteQueryHost(this.#deps, {
      el: this.containerEl,
      sourcePath: () => sourcePath,
      storage: { text, textInNote: true },
      view: this.#source,
    });
    this.addChild(host);
    host.onSearch((typed) => this.#searches.keep(this, typed));
    const { slot } = this;
    const typed = slot && this.#searches.take(slot);
    if (typed) host.resumeSearch(this.#source, typed);
    else host.setText(this.#source);
    this.#host = host;
  }

  /** An embed of a part of the note draws it from these texts too. */
  #followIndex(note: TFile): void {
    const { metadataCache, vault } = this.#deps.app;
    this.registerEvent(
      metadataCache.on("changed", (changed, text, cache) => {
        if (changed !== note) return;
        this.#indexed = [{ text, cache }, ...this.#indexed.slice(0, 1)];
      }),
    );
    void vault.cachedRead(note).then((text) => {
      if (this.#indexed.length > 0) return;
      this.#indexed = [{ text, cache: metadataCache.getFileCache(note) }];
    });
  }

  override unload(): void {
    this.#leaving.abort();
    this.#searches.release(this);
    super.unload();
  }

  /** Also null when Obsidian does not give `containerEl`, which it does not document. A typed search then goes away with its block. */
  get slot(): BlockSlot | null {
    const { containerEl: pane } = this.#ctx;
    const section = this.#ctx.getSectionInfo(this.containerEl);
    if (this.#leaving.signal.aborted || !pane || !this.#note || !section)
      return null;
    const place = blockPlace(section);
    return place && { pane, note: this.#note, place };
  }

  dropSearch(): void {
    this.#host?.discardTypedSearch();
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
    let inPane = false;
    try {
      inPane =
        !this.#leaving.signal.aborted &&
        (await this.#pane.tryWrite(edit, this.#leaving.signal));
      if (inPane) await saveNote(app, sourcePath);
      else {
        const snapshot = this.#snapshot;
        await replaceInNote(app, { sourcePath, snapshot }, edit);
      }
    } catch (error) {
      if (!inPane) this.#source = previous;
      new BaseNotice(m.query_block_save_failed());
      throw error;
    }
  }
}
