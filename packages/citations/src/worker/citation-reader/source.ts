// The text that a parser reads, with the offset in the note of each character. Pandoc reads the content of a list item, a quote, a cell
// or a bracket as a new text (parseFromString); here each such text keeps its way back.

/** Runs of `s`: from `at[i]` on, character `k` of `s` is character `root[i] + k - at[i]` of the note. */
export interface Source {
  readonly s: string;
  readonly at: readonly number[];
  readonly root: readonly number[];
  /** Where Parsec's position starts, and how many `_chunk` names it has: they decide whether two positions are equal. */
  readonly depth: number;
  readonly line: number;
  readonly col: number;
  /** Where the parsers of brackets failed, in this state of the parser. */
  failed?: {
    readonly at: Set<number>;
    readonly examples: unknown;
    readonly html: string | null;
    readonly divs: number;
    readonly inList: boolean;
    readonly breaks: boolean;
  };
}

export function rootOffset(src: Source, i: number): number {
  let low = 0;
  let high = src.at.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (src.at[mid]! <= i) low = mid;
    else high = mid - 1;
  }
  return src.root[low]! + i - src.at[low]!;
}

export class Chunk {
  readonly parent: Source;
  s = "";
  at: number[] = [];
  root: number[] = [];
  constructor(parent: Source) {
    this.parent = parent;
  }
  /** Adds the characters [from, to) of the parent. */
  slice(from: number, to: number): this {
    const { parent } = this;
    let i = parent.at.length - 1;
    while (i > 0 && parent.at[i]! > from) i--;
    for (let start = from; start < to; i++) {
      const end = Math.min(to, parent.at[i + 1] ?? Infinity);
      const root = parent.root[i]! + start - parent.at[i]!;
      const last = this.at.length - 1;
      if (
        last < 0 ||
        this.root[last]! + this.s.length + (start - from) - this.at[last]! !==
          root
      ) {
        this.at.push(this.s.length + (start - from));
        this.root.push(root);
      }
      start = end;
    }
    this.s += parent.s.slice(from, to);
    return this;
  }
  /** Adds text that stands for the character at `from` of the parent. */
  text(text: string, from: number): this {
    if (text === "") return this;
    this.at.push(this.s.length);
    this.root.push(rootOffset(this.parent, from));
    this.s += text;
    return this;
  }
  done(depth: number, line = 1, col = 1): Source {
    if (this.at.length === 0) {
      this.at.push(0);
      this.root.push(0);
    }
    return { s: this.s, at: this.at, root: this.root, depth, line, col };
  }
}

/** The whole note: no `\r`, tabs as spaces (Pandoc's tabFilter), and three line breaks at the end. */
export function noteSource(text: string, tabStop = 4): Source {
  let s = text;
  const at = [0];
  const root = [0];
  if (/[\t\r]/.test(text)) {
    s = "";
    let col = 0;
    let copied = 0;
    const flush = (i: number, insert: string) => {
      s += text.slice(copied, i) + insert;
      copied = i + 1;
      at.push(s.length);
      root.push(copied);
    };
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      if (c === 9) {
        const width = tabStop - (col % tabStop);
        flush(i, " ".repeat(width));
        col += width;
      } else if (c === 13) flush(i, "");
      else if (c === 10) col = 0;
      else if ((c & 0xfc00) !== 0xdc00) col++;
    }
    s += text.slice(copied);
  }
  let breaks = 0;
  while (breaks < 3 && s.charCodeAt(s.length - 1 - breaks) === 10) breaks++;
  return {
    s: s + "\n".repeat(3 - breaks),
    at,
    root,
    depth: 0,
    line: 1,
    col: 1,
  };
}
