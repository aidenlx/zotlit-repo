import type { ReaderDocument } from "#/core/document/document.ts";
import type { ReaderHost } from "#/core/host.ts";
import type { PageView } from "#/core/viewer/viewer.ts";

export type TextRange = readonly [
  startItem: number,
  startOffset: number,
  endItem: number,
  endOffset: number,
];

const TEXT_OPTIONS = {
  includeMarkedContent: true,
  disableNormalization: true,
  itemSplit: "pdfjs-5.3",
} as const;

const SPACE = /\s/;
const SPACES = /\s/g;

interface Layout {
  readonly items: readonly string[];
  readonly starts: readonly number[];
  readonly text: string;
}

function layoutOf(items: readonly string[]): Layout {
  const starts: number[] = [];
  let at = 0;
  for (const item of items) {
    starts.push(at);
    at += item.length;
  }
  return { items, starts, text: items.join("") };
}

function isSpace(char: string | undefined): boolean {
  return char !== undefined && SPACE.test(char);
}

function align(from: string, to: string): Int32Array {
  const map = new Int32Array(from.length + 1);
  let x = 0;
  let y = 0;
  while (x < from.length) {
    if (y < to.length && from[x] === to[y]) {
      map[x++] = y++;
    } else if (y < to.length && !isSpace(from[x]) && isSpace(to[y])) {
      y++;
    } else {
      map[x++] = y;
    }
  }
  map[from.length] = to.length;
  return map;
}

function textOffset(
  layout: Layout,
  item: number,
  offset: number,
): number | null {
  const text = layout.items[item];
  if (text === undefined) return null;
  return layout.starts[item]! + Math.min(Math.max(offset, 0), text.length);
}

function startPoint(layout: Layout, at: number): [number, number] | null {
  for (let item = 0; item < layout.items.length; item++) {
    const length = layout.items[item]!.length;
    const start = layout.starts[item]!;
    if (length > 0 && at < start + length)
      return [item, Math.max(at - start, 0)];
  }
  return null;
}

function endPoint(layout: Layout, at: number): [number, number] | null {
  for (let item = layout.items.length - 1; item >= 0; item--) {
    const length = layout.items[item]!.length;
    const start = layout.starts[item]!;
    if (length > 0 && at > start) return [item, Math.min(at - start, length)];
  }
  return null;
}

function mapTextRange(
  from: readonly string[],
  to: readonly string[],
  range: TextRange,
): TextRange | null {
  const source = layoutOf(from);
  const target = layoutOf(to);
  if (source.text.replaceAll(SPACES, "") !== target.text.replaceAll(SPACES, ""))
    return null;
  const start = textOffset(source, range[0], range[1]);
  const end = textOffset(source, range[2], range[3]);
  if (start === null || end === null) return null;
  let first = start;
  let last = end - 1;
  while (first <= last && isSpace(source.text[first])) first++;
  while (last >= first && isSpace(source.text[last])) last--;
  if (first > last) return null;
  const map = align(source.text, target.text);
  const head = startPoint(target, map[first]!);
  const tail = endPoint(target, map[last]! + 1);
  return head && tail ? [...head, ...tail] : null;
}

function forkItems(view: PageView): readonly string[] {
  return view._textHighlighter.textContentItemsStr ?? [];
}

export class SelectionLinks {
  readonly #document: ReaderDocument;
  readonly #host: ReaderHost;
  readonly #pages = new Map<number, Promise<readonly string[] | null>>();
  readonly #loaded = new Map<number, readonly string[] | null>();

  constructor(document: ReaderDocument, host: ReaderHost) {
    this.#document = document;
    this.#host = host;
  }

  async linkRange(view: PageView, range: TextRange): Promise<TextRange | null> {
    const items = await this.#items(view.id - 1);
    return items && mapTextRange(forkItems(view), items, range);
  }

  async linkText(
    view: PageView,
    rangeOf: (layerText: string) => {
      readonly start: number;
      readonly end: number;
    },
  ): Promise<TextRange | null> {
    const layout = layoutOf(forkItems(view));
    if (!layout.text) return null;
    const { start, end } = rangeOf(layout.text);
    const head = startPoint(layout, start);
    const tail = endPoint(layout, end);
    return head && tail && this.linkRange(view, [...head, ...tail]);
  }

  async load(pageIndex: number): Promise<void> {
    this.#loaded.set(pageIndex, await this.#items(pageIndex));
  }

  loaded(pageIndex: number): boolean {
    return this.#loaded.has(pageIndex);
  }

  forkRange(view: PageView, range: TextRange): TextRange | null {
    const items = this.#loaded.get(view.id - 1);
    return items ? mapTextRange(items, forkItems(view), range) : null;
  }

  #items(pageIndex: number): Promise<readonly string[] | null> {
    let items = this.#pages.get(pageIndex);
    if (!items) {
      items = this.#read(pageIndex);
      this.#pages.set(pageIndex, items);
    }
    return items;
  }

  async #read(pageIndex: number): Promise<readonly string[] | null> {
    try {
      const page = await this.#document.page(pageIndex);
      const content = await page?.getTextContent(TEXT_OPTIONS);
      return content
        ? content.items.flatMap((item) => ("str" in item ? [item.str] : []))
        : null;
    } catch (error) {
      if (this.#document.current()) {
        this.#host.report(error, { phase: "legacy-selection" });
      }
      return null;
    }
  }
}
