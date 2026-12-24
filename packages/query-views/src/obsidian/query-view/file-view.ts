import type { TFile, ViewStateResult, WorkspaceLeaf } from "obsidian";
import { Scope, TextFileView } from "obsidian";

import "./file-view.css";
import { readSavedQueryViewName } from "./model.ts";
import type { QueryFileHold, QueryFiles } from "./query-files.ts";
import type { QueryViewDeps } from "./view.tsx";
import { QueryView } from "./view.tsx";

export const QUERY_FILE_VIEW_TYPE = "zotlit-query-file";

interface OpenFile {
  readonly hold: QueryFileHold;
  query: QueryView | null;
}

export class QueryFileView extends TextFileView {
  override scope: Scope;
  readonly #deps: QueryViewDeps;
  readonly #files: QueryFiles;
  #open: OpenFile | null = null;
  #viewName: string | null = null;

  constructor(leaf: WorkspaceLeaf, deps: QueryViewDeps, files: QueryFiles) {
    super(leaf);
    this.#deps = deps;
    this.#files = files;
    this.scope = new Scope(deps.app.scope);
    this.contentEl.addClass("zt-root");
  }

  get query(): QueryView {
    const query = this.shownQuery;
    if (!query) throw new Error("The tab has no query file");
    return query;
  }

  get shownQuery(): QueryView | null {
    return this.#open?.query ?? null;
  }

  override getViewType(): string {
    return QUERY_FILE_VIEW_TYPE;
  }

  override getIcon(): string {
    return "list-filter";
  }

  override async onLoadFile(file: TFile): Promise<void> {
    const open: OpenFile = { hold: this.#files.hold(file), query: null };
    this.#open = open;
    await super.onLoadFile(file);
    try {
      await open.hold.text.load();
    } catch (error) {
      if (this.#open !== open) return;
      this.#open = null;
      await open.hold.release();
      throw error;
    }
    if (this.#open !== open) return;
    this.#show(open);
    // Obsidian saves each view that is dirty before it quits.
    this.dirty = true;
  }

  #show(open: OpenFile): void {
    const query = new QueryView(this.#deps, {
      scope: this.scope,
      sourcePath: () => this.file?.path ?? "",
      context: () => undefined,
      text: open.hold.text,
    });
    open.query = query;
    query.selectView(this.#viewName);
    query.register(
      query.registry.subscribe(query.model.wanted, (view) => {
        if (this.#open !== open) return;
        this.#viewName = view;
        this.app.workspace.requestSaveLayout();
        this.leaf.updateHeader();
      }),
    );
    this.addChild(query);
    query.render(this.contentEl, "next-task");
  }

  override async onUnloadFile(file: TFile): Promise<void> {
    const open = this.#open;
    this.#open = null;
    if (open?.query) this.removeChild(open.query);
    await open?.hold.release();
    await super.onUnloadFile(file);
  }

  /** Obsidian reads the file here, also on each `modify`; the shared text reads it instead. */
  override async loadFileInternal(
    _file?: TFile,
    _clear?: boolean,
  ): Promise<void> {}

  override getViewData(): string {
    return this.#open?.hold.text.text ?? "";
  }

  override setViewData(): void {
    this.#open?.hold.text.fileMayHaveChanged();
  }

  override async save(): Promise<void> {
    await this.#open?.hold.text.flush();
  }

  override clear(): void {}

  override getState(): Record<string, unknown> {
    const state = super.getState();
    const view = this.#viewName;
    return view === null ? state : { ...state, view };
  }

  override async setState(
    state: unknown,
    result: ViewStateResult,
  ): Promise<void> {
    const shown = this.#open;
    this.#viewName = readSavedQueryViewName(state);
    await super.setState(state, result);
    if (this.#open === shown) shown?.query?.selectView(this.#viewName);
  }
}
