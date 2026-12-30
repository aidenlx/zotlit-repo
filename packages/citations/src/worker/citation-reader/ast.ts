export type Mode = "normal" | "suppress-author" | "author-in-text";

export interface CiteItem {
  readonly id: string;
  readonly mode: Mode;
  /** Offset in the note of the `@`. */
  readonly at: number;
  readonly end: number;
  readonly prefix: Inline[];
  readonly suffix: Inline[];
}

export type Inline =
  | { t: "Str" | "Code" | "Math" | "RawInline"; c: string }
  | { t: "Space" | "SoftBreak" | "LineBreak" }
  | {
      t:
        | "Emph"
        | "Strong"
        | "Strikeout"
        | "Superscript"
        | "Subscript"
        | "SingleQuoted"
        | "DoubleQuoted"
        | "Underline"
        | "SmallCaps"
        | "Mark"
        | "Span";
      c: Inline[];
    }
  | { t: "Link" | "Image"; c: Inline[]; url: string; wiki?: boolean }
  | { t: "Note"; c: Block[] }
  | { t: "Cite"; items: CiteItem[]; raw: string; start: number; end: number }
  // What Pandoc decides at the end of the document (runF), when all definitions are known.
  | { t: "NoteRef"; ref: string }
  | {
      t: "Ref";
      image: boolean;
      key: string;
      label: Inline[];
      fallback: () => Inline[];
    }
  | {
      t: "TextCite";
      key: string;
      plain: Inline;
      braced?: {
        cite: Inline;
        key: string;
        space: boolean;
        label: () => Inline[];
      };
    };

export interface Block {
  readonly t: string;
  readonly inlines?: Inline[];
  readonly blocks?: Block[];
}

const isBlank = (x: Inline | undefined) =>
  x !== undefined &&
  (x.t === "Space" || x.t === "SoftBreak" || x.t === "LineBreak");

const JOINS = new Set<string>([
  "Emph",
  "Strong",
  "Underline",
  "Strikeout",
  "Superscript",
  "Subscript",
]);

/** Adjacent strings are one string, and blanks in a row are one blank, as Pandoc's Inlines monoid does. */
export function push(out: Inline[], x: Inline): void {
  const last = out[out.length - 1];
  if (last !== undefined) {
    if (x.t === "Str" && last.t === "Str") {
      out[out.length - 1] = { t: "Str", c: last.c + x.c };
      return;
    }
    if (x.t === last.t && JOINS.has(x.t)) {
      const c = [...(last as { c: Inline[] }).c];
      for (const y of (x as { c: Inline[] }).c) push(c, y);
      out[out.length - 1] = { t: x.t, c } as Inline;
      return;
    }
    if (isBlank(x) && isBlank(last)) {
      if (x.t === "LineBreak" || (x.t === "SoftBreak" && last.t === "Space"))
        out[out.length - 1] = x;
      return;
    }
  }
  out.push(x);
}

/** trimInlines: a hard line break stays. */
export function trim(xs: Inline[]): Inline[] {
  const isBlank = (x: Inline | undefined) =>
    x !== undefined && (x.t === "Space" || x.t === "SoftBreak");
  let from = 0;
  let to = xs.length;
  while (from < to && isBlank(xs[from])) from++;
  while (to > from && isBlank(xs[to - 1])) to--;
  return from === 0 && to === xs.length ? xs : xs.slice(from, to);
}
