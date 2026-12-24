import type {
  EmbedComponent,
  EmbedContext,
  EmbedCreator,
} from "#obsidian/query-view/obsidian-private/embed-registry.ts";
import type { TAbstractFile } from "obsidian";
import { Component, Keymap, TFile } from "obsidian";

import { NoteQueryHost } from "./note-host.ts";
import { inPreview, renderPreviewPlaceholder } from "./preview-placeholder.ts";
import type { QueryFileText } from "./query-file-text.ts";
import type { QueryFiles } from "./query-files.ts";
import type { QueryViewDeps } from "./view.tsx";

import { parseQueryFile } from "#core/query-view/query-file.ts";

export class QueryFileEmbed extends Component implements EmbedComponent {
  readonly #deps: QueryViewDeps;
  readonly #context: EmbedContext;
  readonly #files: QueryFiles;
  readonly #viewName: string | null;
  #file: TFile;
  #shown: Promise<void> = Promise.resolve();

  constructor(
    deps: QueryViewDeps,
    {
      context,
      files,
      file,
      viewName,
    }: {
      context: EmbedContext;
      files: QueryFiles;
      file: TFile;
      viewName: string | null;
    },
  ) {
    super();
    this.#deps = deps;
    this.#context = context;
    this.#files = files;
    this.#file = file;
    this.#viewName = viewName;
  }

  override onload(): void {
    const { text, release } = this.#files.hold(this.#file);
    this.register(release);
    const { vault } = this.#deps.app;
    for (const event of [
      vault.on("create", (file) => this.#showFileNowAtPath(file)),
      vault.on("rename", (file) => this.#showFileNowAtPath(file)),
    ])
      this.register(() => vault.offref(event));
    this.#shown = this.#show(text);
    // Obsidian can call `loadFile` before this load.
    this.#shown.catch(() => {});
  }

  loadFile(): Promise<void> {
    return this.#shown;
  }

  #showFileNowAtPath(file: TAbstractFile): void {
    if (!(file instanceof TFile) || file === this.#file) return;
    if (file.path !== this.#file.path) return;
    this.#file = file;
    this.unload();
    this.load();
  }

  async #show(text: QueryFileText): Promise<void> {
    const { containerEl } = this.#context;
    const file = this.#file;
    const viewName = this.#viewName;
    if (inPreview(containerEl)) {
      const name =
        viewName === null ? file.basename : `${file.basename} › ${viewName}`;
      renderPreviewPlaceholder(containerEl, { name });
      await text.load();
      renderPreviewPlaceholder(containerEl, {
        name,
        viewName,
        file: parseQueryFile(text.text ?? ""),
      });
      return;
    }
    const host: NoteQueryHost = new NoteQueryHost(this.#deps, {
      el: containerEl,
      sourcePath: () => this.#context.sourcePath,
      storage: { text, openFile: (event) => this.#open(event, host.viewName) },
      view: `${file.path}#${viewName ?? ""}`,
    });
    host.selectView(viewName);
    this.addChild(host);
    await text.load();
    await host.shown();
  }

  #open(event: MouseEvent, view: string | null): void {
    void this.#deps.app.workspace
      .getLeaf(Keymap.isModEvent(event))
      .openFile(this.#file, {
        active: true,
        state: view === null ? {} : { view },
      });
  }
}

export function createQueryFileEmbed(
  deps: QueryViewDeps,
  files: QueryFiles,
): (...args: Parameters<EmbedCreator>) => QueryFileEmbed {
  return (context, file, subpath) =>
    new QueryFileEmbed(deps, {
      context,
      files,
      file,
      viewName:
        subpath.startsWith("#") && subpath.length > 1 ? subpath.slice(1) : null,
    });
}
