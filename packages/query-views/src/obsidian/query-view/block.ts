import type {
  App,
  MarkdownPostProcessorContext,
  MarkdownSectionInformation,
  Plugin,
} from "obsidian";
import { MarkdownRenderChild, MarkdownView } from "obsidian";

import { BaseNotice } from "@zotlit/obsidian-kit/notice.ts";
import { markdownViewOf } from "@zotlit/obsidian-kit/reading-view.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import type { BlockSlot, SearchHolder } from "./block-searches.ts";
import { BlockSearches, queryBlocksAbove } from "./block-searches.ts";
import { NoteQueryHost } from "./note-host.ts";
import { inPreview, renderPreviewPlaceholder } from "./preview-placeholder.ts";
import type { QueryViewDeps } from "./view.tsx";

import {
  parseQueryFile,
  QUERY_FILE_EXTENSION,
} from "#core/query-view/query-file.ts";
import {
  writeBlockAt,
  writeBlockCode,
} from "#obsidian/query-view/block-write.ts";

const IN_QUERY_VIEW = ".zt-query-view";
const IN_COMMENT = ".zt-annot-comment";
const IN_EMBED = ".markdown-embed";

type QueryBlockPlugin = Pick<
  Plugin,
  "registerMarkdownCodeBlockProcessor" | "registerEvent"
>;

function showsNote(app: App, { pane, sourcePath }: BlockSlot): boolean {
  if (!pane.isConnected) return false;
  if (pane.closest(IN_EMBED) !== null) return true;
  const views = app.workspace
    .getLeavesOfType("markdown")
    .flatMap(({ view }) => (view instanceof MarkdownView ? [view] : []));
  return markdownViewOf(views, pane)?.file?.path === sourcePath;
}

export function registerQueryBlock(
  plugin: QueryBlockPlugin,
  deps: QueryViewDeps,
): void {
  const searches = new BlockSearches();
  plugin.registerEvent(
    deps.app.workspace.on("layout-change", () =>
      searches.dropUnless((slot) => showsNote(deps.app, slot)),
    ),
  );
  plugin.registerMarkdownCodeBlockProcessor(
    QUERY_FILE_EXTENSION,
    (source, el, ctx) => {
      const block = new QueryBlock(el, deps, { ctx, source, searches });
      ctx.addChild(block);
      return block.shown;
    },
  );
}

class QueryBlock extends MarkdownRenderChild implements SearchHolder {
  readonly #deps: QueryViewDeps;
  readonly #ctx: MarkdownPostProcessorContext;
  readonly #searches: BlockSearches;
  #source: string;
  #host: NoteQueryHost | null = null;
  /** Kept because `getSectionInfo` gives null after Obsidian takes the block out of the note. */
  #section: MarkdownSectionInformation | null = null;
  #released = false;
  #leaving = false;

  constructor(
    el: HTMLElement,
    deps: QueryViewDeps,
    {
      ctx,
      source,
      searches,
    }: {
      ctx: MarkdownPostProcessorContext;
      source: string;
      searches: BlockSearches;
    },
  ) {
    super(el);
    this.#deps = deps;
    this.#ctx = ctx;
    this.#source = source;
    this.#searches = searches;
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
    const host = new NoteQueryHost(this.#deps, {
      el: this.containerEl,
      sourcePath: () => sourcePath,
      storage: {
        save: (text) => this.#save(text),
        canSave: () => this.#canSave(),
      },
      view: this.#source,
    });
    this.addChild(host);
    this.#resumeSearch(host);
    host.setText(this.#source);
    this.#host = host;
    this.#searches.holders.add(this);
  }

  override unload(): void {
    this.#readSection();
    this.#releaseSearch();
    this.#searches.holders.delete(this);
    this.#leaving = true;
    super.unload();
  }

  releaseIfReplaced(): void {
    if (!this.#readSection()) this.#releaseSearch();
  }

  #resumeSearch(host: NoteQueryHost): void {
    this.#readSection();
    const slot = this.#slot();
    if (slot === null) return;
    for (const holder of this.#searches.holders) holder.releaseIfReplaced();
    const typed = this.#searches.take(slot);
    if (typed === null) return;
    host.resumeSearch(typed);
    const { name } = typed.view;
    if (parseQueryFile(this.#source).views.some((view) => view.name === name))
      host.selectView(name);
  }

  #releaseSearch(): void {
    if (this.#released) return;
    this.#released = true;
    const typed = this.#host?.unsavedSearch;
    const slot = this.#slot();
    if (typed && slot) this.#searches.keep(slot, typed);
  }

  #slot(): BlockSlot | null {
    const { containerEl: pane, sourcePath } = this.#ctx;
    if (!pane || this.#section === null) return null;
    return { pane, sourcePath, above: queryBlocksAbove(this.#section) };
  }

  /** Returns false when the block has no place in the note. */
  #readSection(): boolean {
    const section = this.#ctx.getSectionInfo(this.containerEl);
    if (section !== null) this.#section = section;
    return section !== null;
  }

  get shown(): Promise<void> {
    return this.#host?.shown() ?? Promise.resolve();
  }

  #canSave(): boolean {
    if (this.#leaving) return this.#section !== null;
    if (this.containerEl.closest(IN_COMMENT) !== null) return false;
    return this.#readSection();
  }

  async #save(file: string): Promise<void> {
    const text = file.replace(/\n$/, "");
    const previous = this.#source;
    if (text === previous) return;
    this.#source = text;
    this.#host?.showsAs(text);
    try {
      const edit = { previous, next: text };
      if (this.#leaving && this.#section !== null)
        await writeBlockAt(
          this.#deps.app,
          {
            sourcePath: this.#ctx.sourcePath,
            lineStart: this.#section.lineStart,
          },
          edit,
        );
      else
        await writeBlockCode(
          this.#deps.app,
          { ctx: this.#ctx, el: this.containerEl },
          edit,
        );
    } catch (error) {
      this.#source = previous;
      new BaseNotice(m.query_block_save_failed());
      throw error;
    }
  }
}
