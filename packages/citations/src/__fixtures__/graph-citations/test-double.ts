import type {
  GraphColorGroup,
  GraphColorGroupSection,
  GraphControlSection,
  GraphOptionListener,
  GraphOptions,
} from "obsidian";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

export const NATIVE_DEFAULT_OPTIONS: GraphOptions = {
  showTags: false,
  showOrphans: true,
};

export function isColorGroups(value: unknown): value is GraphColorGroup[] {
  return Array.isArray(value);
}

const noChildren: ArrayLike<Element> = [];

function rowsEl(): HTMLElement {
  return stubService<HTMLElement>("HTMLElement", {
    children: noChildren as HTMLCollection,
    createEl: ((tag: string) =>
      stubService<HTMLElement>(tag, {})) as HTMLElement["createEl"],
    prepend: () => {},
  });
}

export class FakeControlSection implements GraphControlSection {
  readonly childrenEl = rowsEl();
  readonly optionListeners: Record<string, GraphOptionListener> = {};
  natives = 0;

  setDefaultOptions(): void {
    this.natives += 1;
    this.setOptions(NATIVE_DEFAULT_OPTIONS);
  }

  setOptions(options: GraphOptions): void {
    for (const [key, value] of Object.entries(options)) {
      this.optionListeners[key]?.(value);
    }
  }

  getOptions(): GraphOptions {
    const options: GraphOptions = {};
    for (const [key, listener] of Object.entries(this.optionListeners)) {
      const value = listener();
      if (value !== undefined) options[key] = value;
    }
    return options;
  }
}

export class FakeColorGroupSection implements GraphColorGroupSection {
  readonly childrenEl = stubService<HTMLElement>("HTMLElement", {
    append: () => {},
    createDiv: () =>
      stubService<HTMLDivElement>("HTMLDivElement", { remove: () => {} }),
  });
  #groups: GraphColorGroup[] = [];

  getColoredQueries(): GraphColorGroup[] {
    return this.#groups.map((group) => ({ ...group }));
  }

  setColorQueries(queries: GraphColorGroup[]): void {
    this.#groups = queries.map((group) => ({ ...group }));
  }
}
