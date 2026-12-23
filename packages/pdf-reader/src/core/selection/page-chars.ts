import type { ReaderDocument } from "#/core/document/document.ts";

import type { StructuredChar, TextColumn } from "@zotlit/pdf-structure";
import {
  isVertical,
  readableChars,
  structureChars,
  textColumns,
  zoteroChars,
} from "@zotlit/pdf-structure";

interface PageText {
  readonly chars: readonly StructuredChar[];
  readonly columns: readonly TextColumn[];
  readonly mostlyVertical: boolean;
}

export class PageChars {
  #loaded = new Map<number, PageText>();

  clear(): void {
    this.#loaded = new Map();
  }

  get(pageIndex: number): readonly StructuredChar[] | null {
    return this.#loaded.get(pageIndex)?.chars ?? null;
  }

  columns(pageIndex: number): readonly TextColumn[] | null {
    return this.#loaded.get(pageIndex)?.columns ?? null;
  }

  mostlyVertical(pageIndex: number): boolean {
    return this.#loaded.get(pageIndex)?.mostlyVertical ?? false;
  }

  async load(document: ReaderDocument, pageIndex: number): Promise<void> {
    const loaded = this.#loaded;
    if (loaded.has(pageIndex)) return;
    const [page, content] = await Promise.all([
      document.page(pageIndex),
      document.textContent(pageIndex),
    ]);
    if (!page || !content || loaded.has(pageIndex)) return;
    const [left = 0, bottom = 0, right = 0, top = 0] = page.view;
    const structured = structureChars(
      pageIndex,
      [left, bottom, right, top],
      zoteroChars(content),
    );
    const chars = readableChars(structured.chars);
    loaded.set(pageIndex, {
      chars,
      columns: textColumns(chars),
      mostlyVertical: chars.filter(isVertical).length > chars.length / 2,
    });
  }
}
