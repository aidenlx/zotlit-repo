import type { ReaderDocument } from "#/core/document/document.ts";
import type { Columns } from "#/core/shell/columns.ts";
import type { PDFPageProxy, TextContent } from "#/pdfjs.ts";

import type { StructuredChar, TextColumn } from "@zotlit/pdf-structure";
import {
  isVertical,
  readableChars,
  structureChars,
  textColumns,
  zoteroChars,
} from "@zotlit/pdf-structure";
import { AnnotationMode } from "@zotlit/pdfjs/lib";

import { readingColumns } from "#/core/shell/columns.ts";

interface PageText {
  readonly chars: readonly StructuredChar[];
  readonly columns: readonly TextColumn[];
  readonly mostlyVertical: boolean;
}

function charsOf(
  pageIndex: number,
  { view }: PDFPageProxy,
  content: TextContent,
): readonly StructuredChar[] {
  const [left = 0, bottom = 0, right = 0, top = 0] = view;
  return readableChars(
    structureChars(pageIndex, [left, bottom, right, top], zoteroChars(content))
      .chars,
  );
}

/** `load` keeps more than 1 MB for each page until the document closes. For a page that is only searched, use `readWithoutKeeping`. */
export class PageChars {
  readonly #document: ReaderDocument;
  readonly #loading = new Map<number, Promise<void>>();
  readonly #loaded = new Map<number, PageText>();
  readonly #reading = new Map<number, Promise<Columns | null>>();

  constructor(document: ReaderDocument) {
    this.#document = document;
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

  reading(pageIndex: number): Promise<Columns | null> {
    let reading = this.#reading.get(pageIndex);
    if (!reading) {
      reading = this.#readColumns(pageIndex).catch(() => null);
      this.#reading.set(pageIndex, reading);
    }
    return reading;
  }

  async #readColumns(pageIndex: number): Promise<Columns | null> {
    const text = await this.readWithoutKeeping(pageIndex);
    if (!text) return null;
    const page = await this.#document.page(pageIndex);
    if (!page) return null;
    const columns = this.columns(pageIndex) ?? textColumns(text.chars);
    return readingColumns(page, columns, () =>
      page.getOperatorList({ annotationMode: AnnotationMode.ENABLE_FORMS }),
    );
  }

  load(pageIndex: number): Promise<void> {
    let loading = this.#loading.get(pageIndex);
    if (!loading) {
      loading = this.#load(pageIndex);
      loading.catch(() => this.#loading.delete(pageIndex));
      this.#loading.set(pageIndex, loading);
    }
    return loading;
  }

  async readWithoutKeeping(
    pageIndex: number,
  ): Promise<Pick<PageText, "chars"> | null> {
    await this.#loading.get(pageIndex);
    const loaded = this.get(pageIndex);
    if (loaded) return { chars: loaded };
    const page = await this.#document.page(pageIndex);
    const content = await page?.getTextContent({ includeChars: true });
    return page && content
      ? { chars: charsOf(pageIndex, page, content) }
      : null;
  }

  async #load(pageIndex: number): Promise<void> {
    const [page, content] = await Promise.all([
      this.#document.page(pageIndex),
      this.#document.textContent(pageIndex),
    ]);
    if (!page || !content) return;
    const chars = charsOf(pageIndex, page, content);
    this.#loaded.set(pageIndex, {
      chars,
      columns: textColumns(chars),
      mostlyVertical: chars.filter(isVertical).length > chars.length / 2,
    });
  }
}
