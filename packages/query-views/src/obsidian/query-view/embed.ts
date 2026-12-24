import type {
  EmbedComponent,
  EmbedContext,
  EmbedCreator,
} from "#obsidian/query-view/obsidian-private/embed-registry.ts";
import type { App, TFile } from "obsidian";
import { Component, Keymap } from "obsidian";

import { NoteQueryHost } from "./note-host.ts";
import { inPreview, renderPreviewPlaceholder } from "./preview-placeholder.ts";
import type { QueryFileHold, QueryFiles } from "./query-files.ts";
import type { QueryViewDeps } from "./view.tsx";

import { parseQueryFile } from "#core/query-view/query-file.ts";

export class QueryFileEmbed extends Component implements EmbedComponent {
  readonly #app: App;
  readonly #file: TFile;
  readonly #hold: QueryFileHold;
  readonly #host: NoteQueryHost | null;
  readonly #placeholder: {
    el: HTMLElement;
    name: string;
    viewName: string | null;
  } | null = null;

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
    this.#app = deps.app;
    this.#file = file;
    this.#hold = files.hold(file);
    if (inPreview(context.containerEl)) {
      const name =
        viewName === null ? file.basename : `${file.basename} › ${viewName}`;
      renderPreviewPlaceholder(context.containerEl, { name });
      this.#placeholder = { el: context.containerEl, name, viewName };
      this.#host = null;
      return;
    }
    this.#host = new NoteQueryHost(deps, {
      el: context.containerEl,
      sourcePath: () => context.sourcePath,
      storage: {
        text: this.#hold.text,
        openFile: (event) => this.#open(event),
      },
      view: `${file.path}#${viewName ?? ""}`,
    });
    this.#host.selectView(viewName);
  }

  override onload(): void {
    if (this.#host !== null) this.addChild(this.#host);
  }

  override onunload(): void {
    void this.#hold.release();
  }

  async loadFile(): Promise<void> {
    const { text } = this.#hold;
    await text.load();
    const placeholder = this.#placeholder;
    if (placeholder !== null) {
      const file = parseQueryFile(text.text ?? "");
      renderPreviewPlaceholder(placeholder.el, { ...placeholder, file });
    }
    await this.#host?.shown();
  }

  #open(event: MouseEvent): void {
    const view = this.#host?.viewName ?? null;
    void this.#app.workspace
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
