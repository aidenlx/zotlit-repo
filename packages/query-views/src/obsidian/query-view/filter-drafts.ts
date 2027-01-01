import type { FilterSection } from "#core/query-view/query-file.ts";

import type { FilterDraft } from "@zotlit/template-workbench/obsidian/workbench-ui/index.tsx";

import type { ViewId } from "./query-file-document.ts";

export interface SectionDrafts {
  get(section: FilterSection): FilterDraft | undefined;
  set(section: FilterSection, draft: FilterDraft): void;
}

export class FilterDrafts {
  #all: FilterDraft | undefined;
  readonly #views = new Map<ViewId, FilterDraft>();

  of(view: ViewId): SectionDrafts {
    return {
      get: (section) => (section === "all" ? this.#all : this.#views.get(view)),
      set: (section, draft) => {
        if (section === "all") this.#all = draft;
        else this.#views.set(view, draft);
      },
    };
  }
}
