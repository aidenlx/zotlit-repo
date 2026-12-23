import type { ReaderDocument } from "#/core/document/document.ts";

import type { StructuredChar } from "@zotlit/pdf-structure";
import {
  readableChars,
  structureChars,
  zoteroChars,
} from "@zotlit/pdf-structure";

/** The characters of each page as Zotero orders them. */
export class PageChars {
  #loaded = new Map<number, readonly StructuredChar[]>();

  clear(): void {
    this.#loaded = new Map();
  }

  get(pageIndex: number): readonly StructuredChar[] | null {
    return this.#loaded.get(pageIndex) ?? null;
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
    const { chars } = structureChars(
      pageIndex,
      [left, bottom, right, top],
      zoteroChars(content),
    );
    loaded.set(pageIndex, readableChars(chars));
  }
}
