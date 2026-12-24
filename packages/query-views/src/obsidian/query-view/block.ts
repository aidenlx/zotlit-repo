import type { MarkdownPostProcessorContext, Plugin } from "obsidian";
import { MarkdownRenderChild } from "obsidian";

import { BaseNotice } from "@zotlit/obsidian-kit/notice.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import type { BlockSlot, SlottedBlock } from "./block-searches.ts";
import { BlockSearches, queryBlocksAbove } from "./block-searches.ts";
import { NoteQueryHost } from "./note-host.ts";
import { inPreview, renderPreviewPlaceholder } from "./preview-placeholder.ts";
import { QueryFileText } from "./query-file-text.ts";
import type { QueryFiles } from "./query-files.ts";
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

type QueryBlockPlugin = Pick<Plugin, "registerMarkdownCodeBlockProcessor">;

export function registerQueryBlock(
  plugin: QueryBlockPlugin,
  deps: QueryViewDeps,
  files: QueryFiles,
): void {
  const searches = new BlockSearches();
  plugin.registerMarkdownCodeBlockProcessor(
    QUERY_FILE_EXTENSION,
    (source, el, ctx) => {
      const block = new QueryBlock(el, deps, {
        ctx,
        source,
        searches,
        files,
      });
      ctx.addChild(block);
      return block.shown;
    },
  );
}

class QueryBlock extends MarkdownRenderChild implements SlottedBlock {
  readonly #deps: QueryViewDeps;
  readonly #ctx: MarkdownPostProcessorContext;
  readonly #searches: BlockSearches;
  readonly #files: QueryFiles;
  #source: string;
  #host: NoteQueryHost | null = null;
  #lineStart: number | null = null;
  #leaving = false;

  constructor(
    el: HTMLElement,
    deps: QueryViewDeps,
    {
      ctx,
      source,
      searches,
      files,
    }: {
      ctx: MarkdownPostProcessorContext;
      source: string;
      searches: BlockSearches;
      files: QueryFiles;
    },
  ) {
    super(el);
    this.#deps = deps;
    this.#ctx = ctx;
    this.#source = source;
    this.#searches = searches;
    this.#files = files;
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
    const text = new QueryFileText({
      write: (file) => this.#save(file),
      canWrite: () => this.#canSave(),
    });
    this.register(this.#files.saveAtQuit(text).release);
    const host = new NoteQueryHost(this.#deps, {
      el: this.containerEl,
      sourcePath: () => sourcePath,
      storage: { text },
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

  override unload(): void {
    const { containerEl } = this.#ctx;
    if (containerEl) this.#searches.follow(containerEl);
    this.#leaving = true;
    super.unload();
  }

  /** Also null when Obsidian does not give `containerEl`, which it does not document. A typed search then goes away with its block. */
  get slot(): BlockSlot | null {
    const { containerEl: container, sourcePath } = this.#ctx;
    const section = this.#ctx.getSectionInfo(this.containerEl);
    if (this.#leaving || !container || section === null) return null;
    return { container, sourcePath, blocksAbove: queryBlocksAbove(section) };
  }

  get shown(): Promise<void> {
    return this.#host?.shown() ?? Promise.resolve();
  }

  #canSave(): boolean {
    if (this.#leaving) return this.#lineStart !== null;
    const el = this.containerEl;
    if (el.closest(IN_COMMENT) !== null) return false;
    const info = this.#ctx.getSectionInfo(el);
    if (info !== null) this.#lineStart = info.lineStart;
    return info !== null;
  }

  async #save(file: string): Promise<void> {
    const text = file.replace(/\n$/, "");
    const previous = this.#source;
    if (text === previous) return;
    this.#source = text;
    this.#host?.showsAs(text);
    try {
      const edit = { previous, next: text };
      if (this.#leaving && this.#lineStart !== null)
        await writeBlockAt(
          this.#deps.app,
          { sourcePath: this.#ctx.sourcePath, lineStart: this.#lineStart },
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
