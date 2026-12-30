// A port of the part of Pandoc 3.15's Markdown reader (src/Text/Pandoc/Readers/Markdown.hs, Parsing/*.hs) that decides the citations.
// Copyright (C) 2006-2024 John MacFarlane, GPL-2.0-or-later. Each method has the name of the Haskell parser that it follows.
// A method returns false or null and restores the state when Pandoc's parser fails.
import { decodeHTMLStrict } from "entities/decode";

import type { Block, CiteItem, Inline } from "./ast.ts";
import { push, trim } from "./ast.ts";
import {
  isAlnum,
  isDigit,
  isLetter,
  isLower,
  isPunctuation,
  isSpace,
  isUpper,
} from "./chars.ts";
import type { Tag } from "./html.ts";
import {
  elementEnd,
  isBlockTag,
  isInlineTag,
  readTag,
  VERBATIM,
  VOID,
} from "./html.ts";
import { rawConTeXt, rawLaTeXBlock, rawLaTeXInline } from "./latex.ts";
import type { Source } from "./source.ts";
import { Chunk, rootOffset } from "./source.ts";
import { gridRows, splitByWidths } from "./table-text.ts";
import { ABBREVIATIONS, SCHEMES } from "./tables.ts";

export interface Extensions {
  bareUris: boolean;
  exampleLists: boolean;
  blankBeforeBlockquote: boolean;
  titleBlock: boolean;
  yamlBlock: boolean;
  simpleTables: boolean;
  multilineTables: boolean;
}

interface Def<T> {
  readonly key: string;
  readonly value: T;
  readonly next: Def<T> | null;
}

interface State {
  readonly links: boolean;
  readonly breaks: boolean;
  readonly inList: boolean;
  readonly quote: 0 | 1 | 2;
  readonly html: string | null;
  readonly divs: number;
  readonly examples: Def<number> | null;
  readonly nextExample: number;
  readonly keys: Def<string> | null;
  readonly headerKeys: Def<string> | null;
  readonly notes: Def<Block[]> | null;
}

const find = <T>(d: Def<T> | null, key: string): T | undefined => {
  for (let entry = d; entry; entry = entry.next)
    if (entry.key === key) return entry.value;
  return undefined;
};

const NL = 10,
  SP = 32,
  BQ = 96,
  BSL = 92,
  LB = 91,
  RB = 93,
  LC = 123,
  RC = 125,
  LP = 40,
  RP = 41,
  AT = 64,
  DASH = 45,
  SEMI = 59,
  DQ = 34,
  SQ = 39,
  LT = 60,
  GT = 62;
const isSpaceChar = (c: number) => c === SP || c === 9 || c === NL || c === 13;
const STR = (c: string): Inline => ({ t: "Str", c });

const depthLimit = new Error("nesting limit");
export class Parser {
  src: Source;
  s: string;
  n: number;
  i = 0;
  st: State = {
    links: true,
    breaks: true,
    inList: false,
    quote: 0,
    html: null,
    divs: 0,
    examples: null,
    nextExample: 1,
    keys: null,
    headerKeys: null,
    notes: null,
  };
  /** Where the last word ended (stateLastStrPos). */
  strSrc: Source | null = null;
  strAt = 0;
  readonly ext: Extensions;

  constructor(src: Source, ext: Extensions) {
    this.src = src;
    this.s = src.s;
    this.n = src.s.length;
    this.ext = ext;
  }

  target(key: string): string | undefined {
    return find(this.st.keys, key) ?? find(this.st.headerKeys, key);
  }
  noteBlocks(ref: string): Block[] | undefined {
    return find(this.st.notes, ref);
  }
  example(label: string): number | undefined {
    return find(this.st.examples, label);
  }

  /**
   * Remembers where a parser of a bracket failed. Without this, brackets that stay open take exponential time, as they do in Pandoc.
   * The place of the last word can matter only when it is in another text, so those cases run again.
   */
  readonly #successes = new WeakMap<
    Source,
    Map<
      number,
      { value: unknown; end: number; strSrc: Source | null; strAt: number }
    >
  >();
  #once<T>(kind: number, f: () => T | null): T | null {
    const { src, st, strSrc } = this;
    if (strSrc !== null && strSrc !== src && strSrc.depth >= src.depth)
      return f();
    let memo = src.failed;
    if (
      !memo ||
      memo.examples !== st.examples ||
      memo.html !== st.html ||
      memo.divs !== st.divs ||
      memo.inList !== st.inList ||
      memo.breaks !== st.breaks
    )
      src.failed = memo = {
        at: new Set(),
        examples: st.examples,
        html: st.html,
        divs: st.divs,
        inList: st.inList,
        breaks: st.breaks,
      };
    const key = this.i * 32 + kind * 8 + (st.links ? 4 : 0) + st.quote;
    if (memo.at.has(key)) return null;
    let entries = this.#successes.get(src);
    const saved = entries?.get(key);
    if (saved && kind !== 1) {
      this.i = saved.end;
      this.strSrc = saved.strSrc;
      this.strAt = saved.strAt;
      return saved.value as T;
    }
    const got = f();
    if (got === null) memo.at.add(key);
    else if (kind !== 1) {
      if (!entries) {
        entries = new Map();
        this.#successes.set(src, entries);
      }
      entries.set(key, {
        value: got,
        end: this.i,
        strSrc: this.strSrc,
        strAt: this.strAt,
      });
    }
    return got;
  }

  /** Above zero in a prefix or a suffix: only there does the text itself count. */
  #keep = 0;
  #add(out: Inline[], x: Inline): void {
    if (this.#keep > 0 || !isText(x)) push(out, x);
  }

  // ---- positions and state

  #attempt<T>(f: () => T | false | null): T | false | null {
    const { i, st, strSrc, strAt } = this;
    const r = f();
    if (r === false || r === null) {
      this.i = i;
      this.st = st;
      this.strSrc = strSrc;
      this.strAt = strAt;
    }
    return r;
  }
  #looks(f: () => unknown): boolean {
    const { i, st, strSrc, strAt } = this;
    const r = f();
    this.i = i;
    this.st = st;
    this.strSrc = strSrc;
    this.strAt = strAt;
    return r !== false && r !== null;
  }
  #set(change: Partial<State>): void {
    this.st = { ...this.st, ...change };
  }
  #column(i: number): number {
    const start = this.s.lastIndexOf("\n", i - 1) + 1;
    let col = start === 0 ? this.src.col : 1;
    for (let k = start; k < i; k++)
      if ((this.s.charCodeAt(k) & 0xfc00) !== 0xdc00) col++;
    return col;
  }
  #updateLastStr(): void {
    this.strSrc = this.src;
    this.strAt = this.i;
  }
  #notAfterString(): boolean {
    const { strSrc, strAt, src, i } = this;
    if (strSrc === null) return true;
    if (strSrc === src) return strAt !== i;
    if (strSrc.depth !== src.depth) return true;
    // Positions of two texts are equal when line and column are.
    const place = (x: Source, k: number) => {
      const head = x.s.slice(0, k);
      const line = head.split("\n").length;
      const col =
        Array.from(head.slice(head.lastIndexOf("\n") + 1)).length +
        (line === 1 ? x.col : 1);
      return `${line + x.line}:${col}`;
    };
    return place(strSrc, strAt) !== place(src, i);
  }
  /** parseFromString: runs `f` on another text. With `reset`, parseFromString'. */
  within<T>(src: Source, reset: boolean, f: () => T): T {
    const { src: outer, i, strSrc, strAt } = this;
    if (reset) this.strSrc = null;
    this.src = src;
    this.s = src.s;
    this.n = src.s.length;
    this.i = 0;
    const r = f();
    this.src = outer;
    this.s = outer.s;
    this.n = outer.s.length;
    this.i = i;
    if (reset) {
      this.strSrc = strSrc;
      this.strAt = strAt;
    }
    return r;
  }
  #sub(from: number, to: number): Source {
    return new Chunk(this.src).slice(from, to).done(this.src.depth + 1);
  }

  // ---- small parsers

  #code_(i = this.i): number {
    return i < this.n ? this.s.charCodeAt(i) : -1;
  }
  #point(i = this.i): number {
    return i < this.n ? this.s.codePointAt(i)! : -1;
  }
  #skipSpaces(): void {
    while (this.#code_() === SP) this.i++;
  }
  #blankAt(start: number): number {
    let i = start;
    while (this.#code_(i) === SP) i++;
    return this.#code_(i) === NL ? i + 1 : -1;
  }
  #blankline(): boolean {
    const at = this.#blankAt(this.i);
    if (at < 0) return false;
    this.i = at;
    return true;
  }
  #blanklines(): number {
    let k = 0;
    while (this.#blankline()) k++;
    return k;
  }
  #spnl(): boolean {
    const i = this.i;
    this.#skipSpaces();
    if (this.#code_() === NL) this.i++;
    this.#skipSpaces();
    if (this.#code_() !== NL) return true;
    this.i = i;
    return false;
  }
  #line(): { from: number; to: number } | null {
    const to = this.s.indexOf("\n", this.i);
    if (to < 0) return null;
    const from = this.i;
    this.i = to + 1;
    return { from, to };
  }
  #skipNonindentSpaces(): boolean {
    let k = 0;
    while (k < 3 && this.#code_(this.i + k) === SP) k++;
    if (this.#code_(this.i + k) === SP) return false;
    this.i += k;
    return true;
  }
  #gobbleSpaces(k: number): boolean {
    if (k < 0) return false;
    for (let j = 0; j < k; j++)
      if (this.#code_(this.i + j) !== SP) return false;
    this.i += k;
    return true;
  }
  #gobbleAtMost(k: number): number {
    let j = 0;
    while (j < k && this.#code_(this.i + j) === SP) j++;
    this.i += j;
    return j;
  }
  #indentSpaces(): boolean {
    return this.#gobbleSpaces(4);
  }
  #string(x: string): boolean {
    if (!this.s.startsWith(x, this.i)) return false;
    this.i += x.length;
    return true;
  }

  /** escapedChar', or -1. */
  #escaped(): number {
    if (this.#code_() !== BSL) return -1;
    const c = this.#point(this.i + 1);
    if (c < 0 || c === NL || c === 13 || isAlnum(c)) return -1;
    this.i += c > 0xffff ? 3 : 2;
    return c;
  }
  #characterReference(): string | null {
    if (this.#code_() !== 38) return null;
    for (let j = this.i + 1; j < this.n; j++) {
      const c = this.s.charCodeAt(j);
      if (isSpaceChar(c)) return null;
      if (c !== SEMI) continue;
      if (j === this.i + 1) return null;
      const entity = this.s.slice(this.i, j + 1);
      const text = decodeHTMLStrict(entity);
      if (text === entity) return null;
      this.i = j + 1;
      return text;
    }
    return null;
  }
  /** One litChar as text, or null. */
  #litChar(): string | null {
    const e = this.#escaped();
    if (e >= 0) return String.fromCodePoint(e);
    const r = this.#characterReference();
    if (r !== null) return r;
    const c = this.#point();
    if (c < 0) return null;
    if (c !== NL) {
      this.i += c > 0xffff ? 2 : 1;
      return String.fromCodePoint(c);
    }
    if (this.#blankAt(this.i + 1) >= 0) return null;
    this.i++;
    return " ";
  }
  #charsInBalanced(
    open: number,
    close: number,
    one: () => string | null,
  ): string | null {
    return this.#attempt(() => {
      if (this.#code_() !== open) return null;
      this.i++;
      let text = "";
      for (;;) {
        const c = this.#code_();
        if (c === close) {
          this.i++;
          return text;
        }
        const part =
          c === open ? this.#charsInBalanced(open, close, one) : one();
        if (part === null) return null;
        text +=
          c === open
            ? String.fromCharCode(open) + part + String.fromCharCode(close)
            : part;
      }
    }) as string | null;
  }
  #quotedTitle(q: number): boolean {
    return this.#attempt(() => {
      if (this.#code_() !== q) return false;
      this.i++;
      if (isSpace(this.#code_())) return false;
      for (;;) {
        if (this.#code_() === q && !isAlnum(this.#point(this.i + 1))) {
          this.i++;
          return true;
        }
        if (this.#code_() === q && this.#quotedTitle(q)) continue;
        if (this.#litChar() === null) return false;
      }
    }) as boolean;
  }

  // ---- attributes

  /** The classes of an attribute list, or null. */
  attributes(): string[] | null {
    if (this.#code_() !== LC) return null;
    return this.#attempt(() => {
      this.i++;
      if (!this.#spnl()) return null;
      const classes: string[] = [];
      while (this.#attribute(classes)) if (!this.#spnl()) return null;
      if (this.#code_() !== RC) return null;
      this.i++;
      return classes;
    }) as string[] | null;
  }
  #identifier(): string | null {
    if (!isLetter(this.#point())) return null;
    const from = this.i;
    for (;;) {
      const c = this.#point();
      if (
        c < 0 ||
        !(isAlnum(c) || c === DASH || c === 95 || c === 58 || c === 46)
      )
        break;
      this.i += c > 0xffff ? 2 : 1;
    }
    return this.s.slice(from, this.i);
  }
  #attribute(classes: string[]): boolean {
    const c = this.#code_();
    if (c === DASH) {
      this.i++;
      return true;
    }
    if (c === 35) {
      const from = ++this.i;
      for (;;) {
        const d = this.#point();
        if (
          d < 0 ||
          !(isAlnum(d) || d === DASH || d === 95 || d === 58 || d === 46)
        )
          break;
        this.i += d > 0xffff ? 2 : 1;
      }
      if (this.i > from) return true;
      this.i = from - 1;
      return false;
    }
    if (c === 46) {
      this.i++;
      const name = this.#identifier();
      if (name === null) {
        this.i--;
        return false;
      }
      classes.push(name);
      return true;
    }
    return this.#keyVal(classes);
  }
  #keyVal(classes: string[]): boolean {
    return this.#attempt(() => {
      const key = this.#identifier();
      if (key === null || this.#code_() !== 61) return false;
      this.i++;
      const value =
        this.#enclosed(DQ) ??
        this.#enclosed(SQ) ??
        (this.#string('""') || this.#string("''") ? "" : this.#bareValue());
      if (key === "class") classes.push(...value.split(/\s+/).filter(Boolean));
      return true;
    }) as boolean;
  }
  #enclosed(q: number): string | null {
    return this.#attempt(() => {
      if (
        this.#code_() !== q ||
        isSpace(this.#code_(this.i + 1)) ||
        this.#code_(this.i + 1) === q
      )
        return null;
      this.i++;
      let text = "";
      while (this.#code_() !== q) {
        const part = this.#litChar();
        if (part === null) return null;
        text += part;
      }
      this.i++;
      return text;
    }) as string | null;
  }
  #bareValue(): string {
    let text = "";
    for (;;) {
      const e = this.#escaped();
      if (e >= 0) {
        text += String.fromCodePoint(e);
        continue;
      }
      const c = this.#point();
      if (c < 0 || c === SP || c === NL || c === RC) return text;
      text += String.fromCodePoint(c);
      this.i += c > 0xffff ? 2 : 1;
    }
  }
  #rawAttribute(): boolean {
    const m = /^\{ *=[\p{L}\p{N}_-]+ *\}/u.exec(
      this.s.slice(this.i, this.i + 80),
    );
    if (!m) return false;
    this.i += m[0].length;
    return true;
  }

  // ---- inlines

  inlines(): Inline[] {
    const out: Inline[] = [];
    while (this.inline(out));
    return out;
  }

  #nesting = 0;

  inline(out: Inline[]): boolean {
    if (this.#nesting + this.src.depth >= 64) throw depthLimit;
    this.#nesting++;
    const ok = this.#readInline(out);
    this.#nesting--;
    return ok;
  }

  #readInline(out: Inline[]): boolean {
    const c = this.#code_();
    if (c < 0) return false;
    let ok = false;
    switch (c) {
      case SP:
        ok = this.#whitespace(out);
        break;
      case NL:
        ok = this.#endline(out);
        break;
      case BQ:
        ok = this.#code(out);
        break;
      case 95:
      case 42:
        ok = this.#enclosure(out, c);
        break;
      case 94:
        ok = this.#inlineNote(out) || this.#superscript(out);
        break;
      case LB:
        ok =
          this.#note(out) ||
          this.cite(out) ||
          this.#bracketedSpan(out) ||
          this.#wikilink(out, false) ||
          this.#link(out);
        break;
      case 33:
        ok = this.#image(out);
        break;
      case 36:
        ok = this.#math(out);
        break;
      case 126:
        ok = this.#between(out, "~~", "Strikeout") || this.#subscript(out);
        break;
      case 61:
        ok = this.#between(out, "==", "Mark");
        break;
      case LT:
        ok =
          this.#autoLink(out) ||
          this.#spanHtml(out) ||
          this.#rawHtmlInline(out) ||
          this.#ltSign(out);
        break;
      case BSL:
        ok =
          this.#escapedNewline(out) ||
          this.#escapedChar(out) ||
          this.#rawTeX(out);
        break;
      case AT:
        ok = this.cite(out) || (this.ext.exampleLists && this.#exampleRef(out));
        break;
      case DQ:
      case SQ:
      case 0x2019:
      case 46:
        ok = this.#smart(out, c);
        break;
      case DASH:
        ok = this.cite(out) || this.#smart(out, c);
        break;
      case 38: {
        const text = this.#characterReference();
        if (text !== null) {
          this.#add(out, STR(text));
          ok = true;
        }
      }
    }
    return (
      ok ||
      (this.ext.bareUris && this.#bareURL(out)) ||
      this.#str(out) ||
      this.#symbol(out)
    );
  }

  #whitespace(out: Inline[]): boolean {
    const from = this.i;
    this.#skipSpaces();
    const hard = this.i - from > 1 && this.#endline(null);
    if (this.#keep > 0) push(out, { t: hard ? "LineBreak" : "Space" });
    return true;
  }

  #endline(out: Inline[] | null): boolean {
    const i = this.i;
    if (this.#code_() !== NL) return false;
    const at = i + 1;
    if (this.#blankAt(at) >= 0 || !this.st.breaks) return false;
    this.i = at;
    if (this.#stopsLine()) {
      this.i = i;
      return false;
    }
    if (this.i < this.n) {
      this.#skipSpaces();
      if (out) this.#add(out, { t: "SoftBreak" });
    }
    return true;
  }
  #stopsLine(): boolean {
    const { st } = this;
    if (st.inList && this.#looks(() => this.#listStart())) return true;
    if (
      !this.ext.blankBeforeBlockquote &&
      this.#looks(() => this.#quoteStart())
    )
      return true;
    if (this.#code_() === BQ && this.#looks(() => this.#codeBlockFenced()))
      return true;
    return (
      (st.html !== null && this.#atHtmlCloser()) ||
      (st.divs > 0 && this.#looks(() => this.#divFenceEnd()))
    );
  }
  #atHtmlCloser(): boolean {
    const { html } = this.st;
    if (html === null || this.#code_() !== LT) return false;
    return this.#looks(() =>
      this.#htmlTag((t) => t.kind === "close" && t.name === html),
    );
  }

  #code(out: Inline[] | null): boolean {
    const from = this.i;
    let i = from;
    while (this.#code_(i) === BQ) i++;
    const ticks = i - from;
    let text = "";
    const closer = (start: number): number => {
      let at = start;
      while (this.#code_(at) === SP) at++;
      for (let k = 0; k < ticks; k++) if (this.#code_(at + k) !== BQ) return -1;
      return this.#code_(at + ticks) === BQ ? -1 : at + ticks;
    };
    while (this.#code_(i) === SP) i++;
    for (;;) {
      const end = closer(i);
      if (end >= 0) {
        this.i = end;
        break;
      }
      const c = this.#code_(i);
      if (c < 0) return false;
      const start = i;
      if (c === BQ) while (this.#code_(i) === BQ) i++;
      else if (c === NL) {
        if (this.#blankAt(i + 1) >= 0) return false;
        if (this.st.inList) {
          this.i = i + 1;
          const list = this.#looks(() => this.#listStart());
          this.i = from;
          if (list) return false;
        }
        i++;
        text += " ";
        continue;
      } else
        while (
          i < this.n &&
          this.s.charCodeAt(i) !== BQ &&
          this.s.charCodeAt(i) !== NL
        )
          i++;
      text += this.s.slice(start, i);
    }
    const raw = this.#code_() === LC && this.#rawAttribute();
    if (!raw) this.attributes();
    if (out) this.#add(out, { t: raw ? "RawInline" : "Code", c: text.trim() });
    return true;
  }

  #math(out: Inline[] | null): boolean {
    const text = this.#mathWith("$$") ?? this.#mathWith("$");
    if (text === null) return false;
    if (out) this.#add(out, { t: "Math", c: text.trim() });
    if (this.#code_() === SQ || this.#code_() === 0x2019) {
      const c = this.#point(this.i + 1);
      if (!(isSpace(c) || isPunctuation(c)) || c < 0) {
        this.i++;
        if (out) this.#add(out, STR("’"));
      }
    }
    return true;
  }
  #mathWith(d: string): string | null {
    const { s, n } = this;
    if (!s.startsWith(d, this.i)) return null;
    let i = this.i + d.length;
    const single = d === "$";
    if (single && isSpace(this.#point(i))) return null;
    const from = i;
    if (s.startsWith(d, i)) return null;
    const comment = () => {
      const end = s.indexOf("\n", i);
      if (end < 0 || this.#blankAt(end + 1) >= 0) return false;
      i = end + 1;
      return true;
    };
    while (!s.startsWith(d, i)) {
      if (i >= n) return null;
      const c = s.charCodeAt(i);
      if (c === 37) {
        if (!comment()) return null;
      } else if (c === LC) {
        i++;
        for (let depth = 1; depth > 0;) {
          if (i >= n) return null;
          const g = s.charCodeAt(i);
          if (g === 37) {
            if (!comment()) return null;
            continue;
          }
          if (g === NL && this.#blankAt(i + 1) >= 0) return null;
          i++;
          if (g === LC) depth++;
          else if (g === RC) depth--;
          else if (g === BSL) {
            if (i >= n || (s.charCodeAt(i) === NL && this.#blankAt(i + 1) >= 0))
              return null;
            i++;
          }
        }
      } else if (c === SP) {
        while (s.charCodeAt(i) === SP) i++;
        if (single && s.charCodeAt(i) === 36) return null;
      } else if (c === NL) {
        if (this.#blankAt(i + 1) >= 0 || (single && s.charCodeAt(i + 1) === 36))
          return null;
        i++;
      } else if (c === BSL) {
        if (i + 1 >= n) return null;
        i += 2;
      } else i++;
    }
    const to = i;
    i += d.length;
    if (single && isDigit(this.#code_(i))) return null;
    this.i = i;
    return s.slice(from, to);
  }

  #ender(c: number, k: number): boolean {
    for (let j = 0; j < k; j++) if (this.#code_(this.i + j) !== c) return false;
    return c === 42 || !isAlnum(this.#point(this.i + k));
  }
  #enclosure(out: Inline[], c: number): boolean {
    if (c === 95 && !this.#notAfterString()) return false;
    const from = this.i;
    while (this.#code_() === c) this.i++;
    const run = this.i - from;
    if (this.#code_() === SP) {
      this.#add(out, STR(this.s.slice(from, this.i)));
      return this.#whitespace(out);
    }
    if (run === 3) this.#three(out, c);
    else if (run === 2) this.#two(out, c, []);
    else if (run === 1) this.#one(out, c, []);
    else this.#add(out, STR(this.s.slice(from, this.i)));
    return true;
  }
  #three(out: Inline[], c: number): void {
    const xs: Inline[] = [];
    while (!this.#ender(c, 1) && this.inline(xs));
    for (const k of [3, 2, 1]) {
      if (!this.#ender(c, k)) continue;
      this.i += k;
      this.#updateLastStr();
      if (k === 3) this.#add(out, { t: "Strong", c: [{ t: "Emph", c: xs }] });
      else if (k === 2) this.#one(out, c, [{ t: "Strong", c: xs }]);
      else this.#two(out, c, [{ t: "Emph", c: xs }]);
      return;
    }
    this.#add(out, STR(String.fromCharCode(c, c, c)));
    for (const x of xs) this.#add(out, x);
  }
  #two(out: Inline[], c: number, xs: Inline[]): void {
    while (!this.#ender(c, 2) && this.inline(xs));
    if (this.#ender(c, 2)) {
      this.i += 2;
      this.#updateLastStr();
      this.#add(out, { t: "Strong", c: xs });
      return;
    }
    this.#add(out, STR(String.fromCharCode(c, c)));
    for (const x of xs) this.#add(out, x);
  }
  #one(out: Inline[], c: number, xs: Inline[]): void {
    for (;;) {
      if (!this.#ender(c, 1)) {
        if (this.inline(xs)) continue;
        if (this.#code_() !== c) break;
      }
      // A run of two inside: strong text, when no single closer follows.
      if (this.#code_() !== c || this.#code_(this.i + 1) !== c) break;
      this.i += 2;
      if (this.#ender(c, 1)) {
        this.i -= 2;
        break;
      }
      this.#two(xs, c, []);
    }
    if (this.#ender(c, 1)) {
      this.i++;
      this.#updateLastStr();
      this.#add(out, { t: "Emph", c: xs });
      return;
    }
    this.#add(out, STR(String.fromCharCode(c)));
    for (const x of xs) this.#add(out, x);
  }

  /** inlinesBetween, for `~~` and `==`. */
  #between(out: Inline[], d: string, t: "Strikeout" | "Mark"): boolean {
    if (!this.s.startsWith(d, this.i)) return false;
    const next = this.#code_(this.i + 2);
    if (next < 0 || isSpaceChar(next) || next === d.charCodeAt(0)) return false;
    return this.#attempt(() => {
      this.i += 2;
      const xs: Inline[] = [];
      for (
        let first = true;
        first || !this.s.startsWith(d, this.i);
        first = false
      ) {
        if (this.#code_() === SP) {
          this.#whitespace(xs);
          if (this.s.startsWith(d, this.i)) return false;
        } else if (!this.inline(xs)) return false;
      }
      this.i += 2;
      this.#add(out, { t, c: trim(xs) });
      return true;
    }) as boolean;
  }

  /** litBetweenNoSpace, and then its text as inlines. */
  #script(
    out: Inline[],
    mark: number,
    t: "Superscript" | "Subscript",
  ): boolean {
    if (this.#code_() !== mark) return false;
    const chunk = new Chunk(this.src);
    const from = this.i++;
    while (this.#code_() !== mark) {
      const at = this.i;
      const e = this.#escaped();
      if (e >= 0)
        chunk.text(e === SP ? "\u00a0" : String.fromCodePoint(e), at + 1);
      else {
        const r = this.#characterReference();
        if (r !== null) chunk.text(r, at);
        else if (this.attributes() === null) {
          const c = this.#point();
          if (c < 0 || isSpaceChar(c)) {
            this.i = from;
            return false;
          }
          this.i += c > 0xffff ? 2 : 1;
          chunk.slice(at, this.i);
        } else chunk.slice(at, this.i);
      }
    }
    this.i++;
    this.#add(out, {
      t,
      c: this.within(chunk.done(this.src.depth + 1), false, () =>
        this.inlines(),
      ),
    });
    return true;
  }
  #superscript(out: Inline[]): boolean {
    return this.#script(out, 94, "Superscript");
  }
  #subscript(out: Inline[]): boolean {
    return this.#script(out, 126, "Subscript");
  }

  #str(out: Inline[]): boolean {
    const { s, n } = this;
    const from = this.i;
    let i = from;
    while (i < n) {
      const c = s.charCodeAt(i);
      if (c < 128) {
        if (isAlnum(c) || (c === 46 && s.charCodeAt(i + 1) !== 46)) i++;
        else break;
      } else {
        const p = s.codePointAt(i)!;
        if (!isAlnum(p)) break;
        i += p > 0xffff ? 2 : 1;
      }
    }
    if (i === from) return false;
    this.i = i;
    this.#updateLastStr();
    if (this.#keep > 0) push(out, STR(s.slice(from, i)));
    if (
      this.#code_() === SP &&
      s.charCodeAt(i - 1) === 46 &&
      ABBREVIATIONS.has(s.slice(from, i))
    ) {
      const blank: Inline[] = [];
      const mark = this.i;
      this.#whitespace(blank);
      if (this.#looks(() => this.cite([]) || this.#note([]))) this.i = mark;
      else if (blank[0])
        this.#add(out, blank[0].t === "Space" ? STR("\u00a0") : blank[0]);
    }
    return true;
  }

  #symbol(out: Inline[]): boolean {
    const c = this.#point();
    if (c < 0 || c === LT || c === NL || c === SP) return false;
    if (c === BSL && this.#looks(() => this.#rawTeXBlock())) return false;
    this.i += c > 0xffff ? 2 : 1;
    this.#add(out, STR(String.fromCodePoint(c)));
    return true;
  }
  #escapedNewline(out: Inline[] | null): boolean {
    if (this.#code_(this.i + 1) !== NL) return false;
    this.i++;
    if (out) this.#add(out, { t: "LineBreak" });
    return true;
  }
  #escapedChar(out: Inline[] | null): boolean {
    const c = this.#escaped();
    if (c < 0) return false;
    if (out) this.#add(out, STR(c === SP ? "\u00a0" : String.fromCodePoint(c)));
    return true;
  }
  #rawTeX(out: Inline[] | null): boolean {
    const end = rawLaTeXInline(this.s, this.i);
    if (end < 0) return false;
    if (out) this.#add(out, { t: "RawInline", c: this.s.slice(this.i, end) });
    this.i = end;
    return true;
  }

  // ---- quotes and dashes

  #smart(out: Inline[], c: number): boolean {
    if (c === DQ) {
      if (this.st.quote !== 2 && this.#notAfterString() && this.#quoteOpens()) {
        if (!this.#quoted(out, 2)) {
          this.i++;
          this.#add(out, STR("“"));
        }
      } else {
        this.i++;
        this.#add(out, STR("”"));
      }
      return true;
    }
    if (c === SQ) {
      if (this.st.quote !== 1 && this.#notAfterString() && this.#quoteOpens()) {
        if (!this.#quoted(out, 1)) {
          this.i++;
          this.#add(out, STR("’"));
        }
      } else {
        this.i++;
        this.#add(out, STR("’"));
      }
      return true;
    }
    if (c === 0x2019) {
      this.i++;
      this.#add(out, STR("’"));
      return true;
    }
    if (c === DASH) {
      if (this.#code_(this.i + 1) !== DASH) return false;
      const long = this.#code_(this.i + 2) === DASH;
      this.i += long ? 3 : 2;
      this.#add(out, STR(long ? "—" : "–"));
      return true;
    }
    if (!this.#string("...")) return false;
    this.#add(out, STR("…"));
    return true;
  }
  #quoteOpens(): boolean {
    const next = this.#code_(this.i + 1);
    return next >= 0 && !isSpaceChar(next);
  }
  #quoted(out: Inline[], kind: 1 | 2): boolean {
    return this.#attempt(() => {
      const { quote } = this.st;
      this.i++;
      this.#set({ quote: kind });
      const ends = () =>
        kind === 2
          ? this.#code_() === DQ
          : this.#code_() === SQ && !isAlnum(this.#point(this.i + 1));
      if (ends()) return false;
      const xs: Inline[] = [];
      do if (!this.inline(xs)) return false;
      while (!ends());
      this.i++;
      this.#set({ quote });
      this.#add(out, {
        t: kind === 2 ? "DoubleQuoted" : "SingleQuoted",
        c: trim(xs),
      });
      return true;
    }) as boolean;
  }

  // ---- links, spans and notes

  #noteMarker(): string | null {
    if (this.#code_() !== LB || this.#code_(this.i + 1) !== 94) return null;
    let j = this.i + 2;
    for (; ; j++) {
      const c = this.#code_(j);
      if (c < 0 || isSpaceChar(c) || c === 94 || c === LB) return null;
      if (c === RB) break;
    }
    if (j === this.i + 2) return null;
    const ref = this.s.slice(this.i + 2, j);
    this.i = j + 1;
    return ref;
  }
  #note(out: Inline[]): boolean {
    const ref = this.#noteMarker();
    if (ref === null) return false;
    out.push({ t: "NoteRef", ref });
    return true;
  }

  /** inBalancedBrackets without its content: moves after the closing bracket. */
  #balanced(): boolean {
    return (
      this.#code_() === LB &&
      this.#once(2, () => this.#balancedText() || null) === true
    );
  }
  #balancedText(): boolean {
    return this.#attempt(() => {
      this.i++;
      for (let depth = 1; depth > 0;) {
        const c = this.#code_();
        if (c < 0) return false;
        if (c === RB) {
          this.i++;
          depth--;
        } else if (c === LB) {
          this.i++;
          depth++;
        } else if (c === BSL && (this.#escapedChar(null) || this.#rawTeX(null)))
          continue;
        else if (c === BQ && this.#code(null)) continue;
        else if (c === 36 && this.#math(null)) continue;
        else if (c === NL) {
          if (!this.#endline(null)) return false;
        } else if (c === LT && this.#rawHtmlInline(null)) continue;
        else this.i++;
      }
      return true;
    }) as boolean;
  }
  readonly #labels = new Map<
    string,
    { xs: Inline[]; strSrc: Source | null; strAt: number }
  >();

  #content(from: number, to: number): Inline[] {
    const { st, src } = this;
    const sub = this.#sub(from, to);
    if (!sub.s.includes("["))
      return this.within(sub, false, () => this.inlines());
    const key = [
      rootOffset(src, from),
      rootOffset(src, to - 1),
      st.links,
      st.quote,
      st.html,
      st.inList,
      st.divs,
      st.breaks,
      this.#keep > 0,
    ].join(":");
    const saved = this.#labels.get(key);
    if (saved) {
      this.strSrc = saved.strSrc;
      this.strAt = saved.strAt;
      return saved.xs;
    }
    const xs = this.within(sub, false, () => this.inlines());
    this.#labels.set(key, { xs, strSrc: this.strSrc, strAt: this.strAt });
    return xs;
  }

  #inlineNote(out: Inline[]): boolean {
    return this.#attempt(() => {
      const from = this.i++;
      if (!this.#balanced()) return false;
      const to = this.i;
      const next = this.#code_();
      if (
        next === LP ||
        next === LB ||
        (next === LC && this.#looks(() => this.attributes()))
      )
        return false;
      const { quote } = this.st;
      this.#set({ quote: 0 });
      const inlines = this.#content(from + 2, to - 1);
      this.#set({ quote });
      out.push({ t: "Note", c: [{ t: "Para", inlines }] });
      return true;
    }) as boolean;
  }

  #bracketedSpan(out: Inline[]): boolean {
    return this.#attempt(() => {
      if (this.#looks(() => this.#noteMarker())) return false;
      const from = this.i;
      if (!this.#balanced() || this.#code_() !== LC) return false;
      const to = this.i;
      const xs = this.#content(from + 1, to - 1);
      const classes = this.attributes();
      if (classes === null) return false;
      this.#add(out, { t: spanType(classes), c: xs });
      return true;
    }) as boolean;
  }

  #wikilink(out: Inline[], image: boolean): boolean {
    const { s, i } = this;
    if (!s.startsWith("[[", i) || this.#code_(i + 2) === LB) return false;
    const end = s.indexOf("]]", i + 3);
    if (end < 0 || s.startsWith("]]", i + 2)) return false;
    const raw = s.slice(i + 2, end);
    const pipe = raw.indexOf("|");
    const url = pipe < 0 ? raw : raw.slice(0, pipe);
    if (/[\n\r\f\t]/.test(url)) return false;
    this.i = end + 2;
    this.#add(out, {
      t: image ? "Image" : "Link",
      c: [STR(pipe < 0 ? raw : raw.slice(pipe + 1))],
      url,
      wiki: true,
    });
    return true;
  }

  /** The label of a link: its text as inlines, and where it is. */
  #reference(): { from: number; to: number } | null {
    if (this.#looks(() => this.#noteMarker())) return null;
    const from = this.i;
    return this.#balanced() ? { from, to: this.i } : null;
  }
  #link(out: Inline[]): boolean {
    if (!this.st.links) return false;
    return this.#attempt(() => {
      const { st, strSrc, strAt } = this;
      this.#set({ links: false });
      const label = this.#reference();
      if (label === null) return false;
      const xs = trim(this.#content(label.from + 1, label.to - 1));
      // Pandoc puts the whole state from before the label back, with the place of the last word.
      this.st = st;
      this.strSrc = strSrc;
      this.strAt = strAt;
      return this.#linkAfter(out, label, xs, false);
    }) as boolean;
  }
  #image(out: Inline[]): boolean {
    return this.#attempt(() => {
      this.i++;
      if (this.#wikilink(out, true)) return true;
      const label = this.#reference();
      if (label === null) return false;
      return this.#linkAfter(
        out,
        label,
        trim(this.#content(label.from + 1, label.to - 1)),
        true,
      );
    }) as boolean;
  }
  // oxlint-disable-next-line max-params -- Pass the input and the parser options separately.
  #linkAfter(
    out: Inline[],
    label: { from: number; to: number },
    xs: Inline[],
    image: boolean,
  ): boolean {
    const url = this.#source();
    if (url !== null) {
      this.attributes();
      this.#add(out, { t: image ? "Image" : "Link", c: xs, url });
      return true;
    }
    out.push(this.#referenceLink(label, xs, image));
    return true;
  }
  #referenceLink(
    label: { from: number; to: number },
    xs: Inline[],
    image: boolean,
  ): Inline {
    const space = this.#code_() === SP;
    let second: { from: number; to: number } | null = null;
    if (this.#code_() === LB && !this.#looks(() => this.#normalCite()))
      second = this.#reference();
    // Pandoc reads its text here. Only the place of its last word matters, for notAfterString.
    if (second) this.#content(second.from + 1, second.to - 1);
    this.attributes();
    const { s } = this;
    const raw = second === null ? "" : s.slice(second.from, second.to);
    const key = toKey(
      raw === "" || raw === "[]" ? s.slice(label.from, label.to) : raw,
    );
    // Pandoc reads the fallback at once. Its text cannot change what follows, so it is read when it is needed, in the same state.
    const { st, src } = this;
    const keep = this.#keep;
    const fallback = () => {
      const parser = new Parser(src, this.ext);
      parser.st = st;
      parser.#keep = keep;
      const out: Inline[] = [];
      const add = (from: number, to: number) =>
        parser
          .within(parser.#sub(from, to), true, () => parser.inlines())
          .forEach((x) => parser.#add(out, x));
      parser.#add(out, STR(image ? "!" : "["));
      add(image ? label.from : label.from + 1, image ? label.to : label.to - 1);
      if (!image) parser.#add(out, STR("]"));
      if (space) parser.#add(out, { t: "Space" });
      if (second) add(second.from, second.to);
      return out;
    };
    return { t: "Ref", image, key, label: xs, fallback };
  }

  /** `(url "title")`: gives the url. */
  #source(): string | null {
    if (this.#code_() !== LP) return null;
    return this.#once(3, () => this.#target_());
  }
  #target_(): string | null {
    return this.#attempt(() => {
      this.i++;
      this.#skipSpaces();
      let url = this.#litAngle();
      if (url === null) {
        const data =
          /^data:[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]*\/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]*(?:;\s*[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]*=[^;]*)*;base64,(?:[A-Za-z0-9/+ \n]|%[0-9A-Fa-f]{2})*=*/i.exec(
            this.#code_() === 100 || this.#code_() === 68
              ? this.s.slice(this.i)
              : "",
          );
        if (data) {
          url = data[0];
          this.i += url.length;
        } else url = this.#sourceURL();
      }
      this.#linkTitle();
      this.#skipSpaces();
      if (this.#code_() !== RP) return null;
      this.i++;
      return url;
    }) as string | null;
  }
  #linkTitle(): boolean {
    return this.#attempt(
      () => this.#spnl() && (this.#quotedTitle(DQ) || this.#quotedTitle(SQ)),
    ) as boolean;
  }
  #litAngle(): string | null {
    if (this.#code_() !== LT) return null;
    return this.#attempt(() => {
      this.i++;
      let url = "";
      while (this.#code_() !== GT) {
        const part = this.#litChar();
        if (part === null) return null;
        url += part;
      }
      this.i++;
      return url;
    }) as string | null;
  }
  #sourceURL(): string {
    let url = "";
    for (;;) {
      const c = this.#code_();
      if (c < 0) break;
      if (c === LP) {
        const inner = this.#charsInBalanced(LP, RP, () => this.#litChar());
        if (inner !== null) {
          url += `(${inner})`;
          continue;
        }
      }
      if (c === RP) break;
      if (c === SP) {
        const from = this.i;
        this.#skipSpaces();
        const next = this.#code_();
        if (next === DQ || next === SQ || next === RP) {
          this.i = from;
          break;
        }
        url += " ";
        continue;
      }
      if (c === NL && this.#looks(() => this.#linkTitle())) break;
      const part = this.#litChar();
      if (part === null) break;
      url += part;
    }
    return url.split(/\s+/).filter(Boolean).join(" ");
  }

  // ---- HTML

  #htmlTag(test: (tag: Tag) => boolean): Tag | null {
    if (this.#code_() !== LT) return null;
    const tag = readTag(this.s, this.i);
    if (tag === null || !test(tag)) return null;
    this.i = tag.end;
    return tag;
  }
  #rawHtmlInline(out: Inline[] | null): boolean {
    const { html } = this.st;
    const from = this.i;
    if (
      this.#htmlTag(
        (t) => isInlineTag(t) && !(t.kind === "close" && t.name === html),
      ) === null
    )
      return false;
    if (out) this.#add(out, { t: "RawInline", c: this.s.slice(from, this.i) });
    return true;
  }
  #spanHtml(out: Inline[]): boolean {
    return this.#attempt(() => {
      const tag = this.#htmlTag((t) => t.kind === "open" && t.name === "span");
      if (tag === null) return false;
      const xs: Inline[] = [];
      while (
        this.#htmlTag((t) => t.kind === "close" && t.name === "span") === null
      )
        if (!this.inline(xs)) return false;
      this.#add(out, {
        t: spanType(
          (tag.attrs.get("class") ?? "").split(/\s+/).filter(Boolean),
        ),
        c: xs,
      });
      return true;
    }) as boolean;
  }
  #ltSign(out: Inline[]): boolean {
    if (this.#atHtmlCloser() || this.#looks(() => this.#htmlTag(isBlockTag)))
      return false;
    this.i++;
    this.#add(out, STR("<"));
    return true;
  }
  #autoLink(out: Inline[]): boolean {
    if (!this.st.links) return false;
    return this.#attempt(() => {
      this.i++;
      const from = this.i;
      const uri = this.#uri();
      if (!uri && !this.#email()) return false;
      while (this.#code_() !== GT) {
        const c = this.#code_();
        if (c < 0 || isSpaceChar(c)) return false;
        this.i++;
      }
      const url = this.s.slice(from, this.i++);
      this.attributes();
      this.#add(out, {
        t: "Link",
        c: [STR(url)],
        url: uri
          ? url
          : `mailto:${url.replaceAll(/[{}^|"]/g, encodeURIComponent)}`,
      });
      return true;
    }) as boolean;
  }
  #bareURL(out: Inline[]): boolean {
    if (!this.st.links || !isAlnum(this.#point())) return false;
    const from = this.i;
    const uri = this.#uri();
    if (!uri && !this.#email()) return false;
    if (/^\s*<\/a\s*>/i.test(this.s.slice(this.i))) {
      this.i = from;
      return false;
    }
    const url = this.s.slice(from, this.i);
    this.#add(out, {
      t: "Link",
      c: [STR(url)],
      url: uri
        ? url
        : `mailto:${url.replaceAll(/[{}^|"]/g, encodeURIComponent)}`,
    });
    return true;
  }
  #uri(): boolean {
    return this.#attempt(() => {
      const m = /^([a-z][a-z0-9.+-]*):/i.exec(
        this.s.slice(this.i, this.i + 48),
      );
      if (!m || !SCHEMES.has(m[1]!.toLowerCase())) return false;
      this.i += m[0].length;
      const first = this.#code_();
      if (first === 42 || first === 95 || first === RB) return false;
      const isWord = (c: number) =>
        c >= 0 &&
        (isAlnum(c) || "#$%+/@\\_-&=".includes(String.fromCodePoint(c)));
      const words = () => {
        const from = this.i;
        for (let c = this.#point(); isWord(c); c = this.#point())
          this.i += c > 0xffff ? 2 : 1;
        return this.i > from;
      };
      const chunk = (): boolean => {
        if (words() || this.#characterReference() !== null) return true;
        const c = this.#point();
        if (c < 0 || isSpace(c) || c === LT || c === GT) return false;
        const from = this.i;
        if (c === 44) while (this.#code_() === 44) this.i++;
        else this.i += c > 0xffff ? 2 : 1;
        if (isWord(this.#point())) return true;
        this.i = from;
        return false;
      };
      const pairs: Record<number, number> = { [LP]: RP, [LC]: RC, [LB]: RB };
      let k = 0;
      for (; ; k++) {
        const close = pairs[this.#code_()];
        if (close !== undefined) {
          const from = this.i++;
          if (chunk() && this.#code_() === close) {
            this.i++;
            continue;
          }
          this.i = from;
        }
        if (!chunk()) break;
      }
      if (k === 0) return false;
      if (this.#code_() === 47) this.i++;
      return true;
    }) as boolean;
  }
  #email(): boolean {
    const m =
      /^[\p{L}\p{N}][\p{L}\p{N}!"#$%&'*+\-/=?^_{|}~;]*(?:\.[\p{L}\p{N}][\p{L}\p{N}!"#$%&'*+\-/=?^_{|}~;]*)*@(?:[\p{L}\p{N}]|-(?=[\p{L}\p{N}]|$))+(?:\.(?:[\p{L}\p{N}]|-(?=[\p{L}\p{N}]|$))+)*/u.exec(
        this.s.slice(this.i),
      );
    if (!m) return false;
    this.i += m[0].length;
    return true;
  }

  // ---- citations

  /** citeKey True, with the offset of the `@`. */
  #citeKey(): { suppress: boolean; key: string; at: number } | null {
    const from = this.i;
    let i = from;
    const suppress = this.#code_() === DASH;
    if (suppress) i++;
    if (this.#code_(i) !== AT || !this.#notAfterString()) return null;
    const at = i++;
    const { s } = this;
    const first = this.#point(i);
    if (first === LC) {
      this.i = i;
      const key = this.#charsInBalanced(LC, RC, () => {
        const c = this.#point();
        if (c < 0 || isSpace(c)) return null;
        this.i += c > 0xffff ? 2 : 1;
        return String.fromCodePoint(c);
      });
      if (key !== null) return { suppress, key, at };
      this.i = from;
      return null;
    }
    if (first < 0 || !(isAlnum(first) || first === 95 || first === 42))
      return null;
    const start = i;
    i += first > 0xffff ? 2 : 1;
    const regular = (c: number) => c >= 0 && (isAlnum(c) || c === 95);
    for (;;) {
      const c = this.#point(i);
      if (regular(c)) i += c > 0xffff ? 2 : 1;
      else if (
        c > 0 &&
        c < 128 &&
        ":.#$%&-+?<>~/".includes(String.fromCharCode(c)) &&
        (regular(this.#point(i + 1)) ||
          ((c === 58 || c === 47) && this.#code_(i + 1) === 47))
      )
        i++;
      else break;
    }
    this.i = i;
    return { suppress, key: s.slice(start, i), at };
  }

  cite(out: Inline[]): boolean {
    const c = this.#code_();
    if (c !== LB) return this.#textualCite(out);
    const from = this.i;
    const items = this.#normalCite();
    if (items === null) return false;
    out.push(this.#citeNode(items, from));
    return true;
  }
  #citeNode(
    items: CiteItem[],
    from: number,
    raw = this.s.slice(from, this.i),
  ): Inline {
    return {
      t: "Cite",
      items,
      raw,
      start: rootOffset(this.src, from),
      end: rootOffset(this.src, this.i - 1) + 1,
    };
  }

  #textualCite(out: Inline[]): boolean {
    const from = this.i;
    const key = this.#citeKey();
    if (key === null) return false;
    if (find(this.st.examples, key.key) !== undefined) {
      this.i = from;
      return false;
    }
    const first: CiteItem = {
      id: key.key,
      mode: key.suppress ? "suppress-author" : "author-in-text",
      at: rootOffset(this.src, key.at),
      end: rootOffset(this.src, this.i - 1) + 1,
      prefix: [],
      suffix: [],
    };
    const plain = this.#citeNode([first], from, `@${key.key}`);
    const node: Extract<Inline, { t: "TextCite" }> = {
      t: "TextCite",
      key: key.key,
      plain,
    };
    const after = this.i;
    const laterItems = this.#attempt(() => {
      if (!this.#spnl()) return null;
      const later = this.#normalCite();
      return later && [first, ...later];
    });
    const cs =
      laterItems === false || laterItems === null
        ? this.#bareloc(first)
        : laterItems;
    if (cs) {
      const raw = this.s.slice(after, this.i);
      const bracket = raw.trimStart();
      node.braced = {
        cite: this.#citeNode(cs, from, `@${key.key} ${raw}`),
        key: toKey(bracket),
        space: bracket !== raw,
        label: this.#deferredLabel(this.i - bracket.length + 1, this.i - 1),
      };
    }
    out.push(node);
    return true;
  }

  #deferredLabel(from: number, to: number) {
    const { src, st } = this;
    const keep = this.#keep;
    return () => {
      const parser = new Parser(src, this.ext);
      parser.st = st;
      parser.#keep = keep;
      return parser.#content(from, to);
    };
  }

  #bareloc(first: CiteItem): CiteItem[] | null {
    return this.#once(1, () => this.#locatorCite(first));
  }
  #locatorCite(first: CiteItem): CiteItem[] | null {
    return this.#attempt(() => {
      if (
        !this.#spnl() ||
        this.#code_() !== LB ||
        this.#code_(this.i + 1) === 94
      )
        return null;
      this.i++;
      const suffix = this.#suffix();
      if (suffix === null) return null;
      let rest: CiteItem[] = [];
      if (this.#code_() === SEMI)
        rest =
          (this.#attempt(() => {
            this.i++;
            return this.#spnl() ? this.#citeList() : null;
          }) as CiteItem[] | null) ?? [];
      if (!this.#spnl() || this.#code_() !== RB) return null;
      this.i++;
      const next = this.#code_();
      if (next === LB || next === LP || next === LC) return null;
      return [{ ...first, suffix }, ...rest];
    }) as CiteItem[] | null;
  }

  #normalCite(): CiteItem[] | null {
    if (this.#code_() !== LB) return null;
    return this.#once(0, () => this.#bracketCite());
  }
  #bracketCite(): CiteItem[] | null {
    return this.#attempt(() => {
      this.i++;
      if (!this.#spnl()) return null;
      const items = this.#citeList();
      if (items === null || !this.#spnl() || this.#code_() !== RB) return null;
      this.i++;
      const next = this.#code_();
      if (next === LP && this.#looks(() => this.#source())) return null;
      if (next === LC && this.#looks(() => this.attributes())) return null;
      if (next === LB && this.#looks(() => this.#reference())) return null;
      return items;
    }) as CiteItem[] | null;
  }

  #citeList(): CiteItem[] | null {
    const items: CiteItem[] = [];
    for (;;) {
      const item = this.#citation();
      if (item === null) return null;
      items.push(item);
      if (this.#code_() !== SEMI) return items;
      this.i++;
      if (!this.#spnl()) {
        this.i--;
        return items;
      }
    }
  }

  #citation(): CiteItem | null {
    this.#keep++;
    const item = this.#citationParts();
    this.#keep--;
    return item;
  }
  #citationParts(): CiteItem | null {
    return this.#attempt(() => {
      const prefix: Inline[] = [];
      for (;;) {
        const c = this.#code_();
        if (c < 0) return null;
        // Pandoc's prefix ends at a `]` too, and takes it: `[a]@K]` is one citation.
        if (c === RB) {
          this.i++;
          break;
        }
        if (c === AT || c === DASH) {
          if (this.#looks(() => this.#citeKey())) break;
        } else if (c === SEMI) return null;
        if (!this.inline(prefix)) return null;
      }
      const key = this.#citeKey();
      if (key === null) return null;
      const at = rootOffset(this.src, key.at);
      const end = rootOffset(this.src, this.i - 1) + 1;
      const suffix = this.#suffix();
      if (suffix === null) return null;
      return {
        id: key.key,
        mode: key.suppress ? "suppress-author" : "normal",
        at,
        end,
        prefix: trim(prefix),
        suffix,
      };
    }) as CiteItem | null;
  }

  #suffix(): Inline[] | null {
    this.#keep++;
    const xs = this.#suffixParts();
    this.#keep--;
    return xs;
  }
  #suffixParts(): Inline[] | null {
    const c = this.#code_();
    const hasSpace = c < 0 || isSpaceChar(c);
    if (!this.#spnl()) return null;
    const xs: Inline[] = [];
    let some = false;
    while (this.#code_() !== SEMI && this.#code_() !== RB && this.inline(xs))
      some = true;
    const rest = trim(xs);
    return hasSpace && some ? [{ t: "Space" }, ...rest] : rest;
  }

  #exampleRef(out: Inline[]): boolean {
    const m = /^@(?:[\p{L}\p{N}]|[_-](?=[\p{L}\p{N}]))*/u.exec(
      this.s.slice(this.i, this.i + 400),
    )!;
    this.i += m[0].length;
    const n = find(this.st.examples, m[0].slice(1));
    this.#add(out, STR(n === undefined ? m[0] : String(n)));
    return true;
  }

  // ---- blocks

  blocks(): Block[] {
    const out: Block[] = [];
    while (this.i < this.n) {
      const { src, i, st } = this;
      let block;
      try {
        block = this.#block();
      } catch (error) {
        if (
          error !== depthLimit ||
          src.depth > 0 ||
          st.inList ||
          st.divs > 0 ||
          st.html
        )
          throw error;
        this.src = src;
        this.s = src.s;
        this.n = src.s.length;
        this.st = st;
        this.#keep = this.#nesting = 0;
        this.strSrc = null;
        const next = this.s.indexOf("\n\n", i);
        this.i = next < 0 ? this.n : next + 2;
        continue;
      }
      if (block === null)
        throw new Error(
          `no block at ${this.i}: ${JSON.stringify(this.s.slice(this.i, this.i + 40))}`,
        );
      if (block !== EMPTY) out.push(block);
    }
    return out;
  }

  #block(): Block | null {
    let k = this.i;
    while (this.#code_(k) === SP) k++;
    const c = this.#code_(k);
    const indented = k > this.i;
    switch (c) {
      case NL:
        if (this.#blanklines() > 0) return EMPTY;
        break;
      case BQ:
      case 126:
        if (this.#codeBlockFenced()) return CODE;
        break;
      case DASH:
        if (this.ext.yamlBlock && this.#yamlBlock()) return EMPTY;
        break;
    }
    if (c === 42 || c === 43 || c === DASH) {
      const list = this.#list(
        "BulletList",
        () => this.#bulletListStart(),
        false,
      );
      if (list) return list;
    }
    if (c === LT) {
      const div = this.#divHtml();
      if (div) return div;
    }
    if (c === 58) {
      const div = this.#divFenced();
      if (div) return div;
    }
    const header = this.#header();
    if (header) return header;
    if (c === LT) {
      const html = this.#htmlBlock();
      if (html) return html;
    }
    if (this.#mayStartTable()) {
      const table = this.#table();
      if (table) return table;
    }
    if (indented && this.#codeBlockIndented()) return CODE;
    if (c === BSL && this.#rawTeXBlock()) return { t: "RawBlock" };
    if (c === 124) {
      const lines = this.#lineBlock();
      if (lines) return lines;
    }
    if (c === GT) {
      const quote = this.#blockQuote();
      if (quote) return quote;
    }
    if ((c === 42 || c === DASH || c === 95) && this.#hrule())
      return { t: "HorizontalRule" };
    if (
      isLower(c) ||
      isUpper(c) ||
      isDigit(c) ||
      c === LP ||
      c === 35 ||
      c === AT
    ) {
      const list = this.#orderedList();
      if (list) return list;
    }
    const definitions = this.#definitionList();
    if (definitions) return definitions;
    if (c === LB && (this.#noteBlock() || this.#referenceKey())) return EMPTY;
    return this.#para();
  }

  #para(): Block | null {
    const from = this.i;
    const xs = this.inlines();
    if (this.i === from) return null;
    const inlines = trim(xs);
    const tight = this.#attempt(() => {
      if (this.#code_() !== NL) return false;
      this.i++;
      if (this.#blanklines() > 0) return true;
      if (
        !this.ext.blankBeforeBlockquote &&
        this.#looks(() => this.#blockQuote())
      )
        return true;
      if (this.#looks(() => this.#codeBlockFenced())) return true;
      const { html, divs } = this.st;
      if (html === "div" && this.#atHtmlCloser()) return true;
      return divs > 0 && this.#looks(() => this.#divFenceEnd());
    });
    return { t: tight ? "Para" : "Plain", inlines };
  }

  #header(): Block | null {
    // Setext: the next line is a run of `=` or `-`.
    const end = this.s.indexOf("\n", this.i);
    if (end >= 0) {
      const u = this.s.charCodeAt(end + 1);
      if (u === 61 || u === DASH) {
        const underline = () => {
          const c = this.#code_();
          if (c !== 61 && c !== DASH) return false;
          while (this.#code_() === c) this.i++;
          return this.#blanklines() > 0;
        };
        const header = this.#attempt(() => {
          const from = this.i;
          this.i = end + 1;
          if (!underline()) return null;
          this.i = from;
          this.#skipSpaces();
          return (
            this.#headerText(
              () => (this.attributes(), this.#blanklines() > 0),
            ) &&
            underline() &&
            this.#headerBlock
          );
        });
        if (header !== false && header !== null) return header;
      }
    }
    if (this.#code_() !== 35) return null;
    return this.#attempt(() => {
      while (this.#code_() === 35) this.i++;
      const c = this.#code_();
      if (c === 46 || c === RP || !(c < 0 || isSpaceChar(c))) return null;
      this.#skipSpaces();
      return (
        this.#headerText(() => {
          while (this.#code_() === 35) this.i++;
          this.#skipSpaces();
          this.attributes();
          return this.#blanklines() > 0;
        }) && this.#headerBlock
      );
    }) as Block | null;
  }
  #headerBlock: Block = EMPTY;
  #headerText(closing: () => boolean): boolean {
    const { breaks } = this.st;
    const from = this.i;
    this.#set({ breaks: false });
    const xs: Inline[] = [];
    while (!this.#looks(closing) && this.inline(xs));
    this.#set({ breaks });
    const raw = this.s.slice(from, this.i);
    if (!closing()) return false;
    if (raw !== "")
      this.#set({
        headerKeys: {
          key: toKey(`[${raw}]`),
          value: "#",
          next: this.st.headerKeys,
        },
      });
    this.#headerBlock = { t: "Header", inlines: trim(xs) };
    return true;
  }

  #hrule(): boolean {
    return this.#attempt(() => {
      this.#skipSpaces();
      const c = this.#code_();
      if (c !== 42 && c !== DASH && c !== 95) return false;
      let k = 0;
      for (; this.#code_() === c || this.#code_() === SP; this.i++)
        if (this.#code_() === c) k++;
      if (k < 3 || this.#code_() !== NL) return false;
      this.i++;
      this.#blanklines();
      return true;
    }) as boolean;
  }

  #codeBlockFenced(): boolean {
    return this.#attempt(() => {
      const from = this.i;
      if (!this.#skipNonindentSpaces()) return false;
      const indent = this.i - from;
      const c = this.#code_();
      if (c !== BQ && c !== 126) return false;
      const start = this.i;
      while (this.#code_() === c) this.i++;
      const size = this.i - start;
      if (size < 3) return false;
      this.#skipSpaces();
      if (!(this.#code_() === LC && this.#rawAttribute())) {
        for (
          let p = this.#point();
          p >= 0 && p !== BQ && p !== LC && p !== RC && !isSpace(p);
          p = this.#point()
        )
          this.i += p > 0xffff ? 2 : 1;
        this.#skipSpaces();
        this.attributes();
      }
      if (!this.#blankline()) return false;
      for (;;) {
        // The closer: at least as many marks, then a blank line.
        let k = 0;
        while (k < 4 && this.#code_(this.i + k) === SP) k++;
        if (k < 4 && this.#code_(this.i + k) === c) {
          let j = this.i + k;
          while (this.#code_(j) === c) j++;
          if (j - this.i - k >= size && this.#blankAt(j) >= 0) {
            this.i = j;
            this.#blanklines();
            return true;
          }
        }
        this.#gobbleAtMost(indent);
        if (this.#line() === null) return false;
      }
    }) as boolean;
  }

  #codeBlockIndented(): boolean {
    let some = false;
    for (;;) {
      const from = this.i;
      this.#blanklines();
      if (
        (!some && this.i !== from) ||
        !this.#indentSpaces() ||
        this.#line() === null
      ) {
        this.i = from;
        break;
      }
      some = true;
    }
    if (some) this.#blanklines();
    return some;
  }

  #quoteStart(): boolean {
    const from = this.i;
    if (!this.#skipNonindentSpaces() || this.#code_() !== GT) {
      this.i = from;
      return false;
    }
    this.i++;
    if (this.#code_() === SP) this.i++;
    return true;
  }
  #blockQuote(): Block | null {
    return this.#attempt(() => {
      const col = this.#column(this.i);
      const line = 1;
      if (!this.#quoteStart()) return null;
      const chunk = new Chunk(this.src);
      for (;;) {
        // emailLine: to the end of the line, and through each line that continues it without a marker.
        const end = this.s.indexOf("\n", this.i);
        const to = end < 0 ? this.n : end;
        chunk.slice(this.i, to);
        this.i = to;
        if (end < 0) break;
        const at = this.i;
        if (this.#endline(null) && !this.#looks(() => this.#quoteStart())) {
          chunk.text("\n", at);
          continue;
        }
        this.i = at + 1;
        if (!this.#quoteStart()) {
          this.i = at;
          break;
        }
        chunk.text("\n", at);
      }
      if (this.#code_() === NL) this.i++;
      else if (this.i < this.n) return null;
      this.#blanklines();
      chunk.text("\n\n", Math.max(0, this.i - 1));
      const src = chunk.done(this.src.depth, line, col);
      return {
        t: "BlockQuote",
        blocks: this.within(src, true, () => this.blocks()),
      };
    }) as Block | null;
  }

  // ---- lists

  #bulletListStart(): boolean {
    return this.#attempt(() => {
      if (this.#code_() === NL) this.i++;
      if (!this.#skipNonindentSpaces()) return false;
      const c = this.#code_();
      if (c !== 42 && c !== 43 && c !== DASH) return false;
      if (c !== 43 && this.#looks(() => this.#hrule())) return false;
      this.i++;
      return this.#markerEnd();
    }) as boolean;
  }
  #markerEnd(): boolean {
    if (this.#code_() === SP) this.i++;
    else if (this.#code_() !== NL) return false;
    let k = 0;
    while (k < 3 && this.#code_(this.i + k) === SP) k++;
    if (this.#code_(this.i + k) !== SP) this.i += k;
    return true;
  }
  /** A marker of an ordered list, as `style delimiter`, or null. `like` asks for the same kind. */
  #orderedListStart(
    like: string | null,
  ): { kind: string; start: number } | null {
    return this.#attempt(() => {
      if (this.#code_() === NL) this.i++;
      if (!this.#skipNonindentSpaces()) return null;
      const m =
        /^(\(?)(?:(\d*@(?:[\p{L}\p{N}]|[_-](?=[\p{L}\p{N}]))*)|(#)|(\d+)|([a-z]+)|([A-Z]+))([.)])/u.exec(
          this.s.slice(this.i, this.i + 300),
        );
      if (!m) return null;
      const [all, open, example, hash, digits, lower, upper, close] = m;
      if (/^p\. \d/.test(this.s.slice(this.i, this.i + 4))) return null;
      if (open && close === ".") return null;
      const delim = close === "." ? "Period" : open ? "TwoParens" : "OneParen";
      const letters = lower ?? upper;
      let kinds: { kind: string; start: number }[];
      if (example !== undefined) {
        if (!this.ext.exampleLists) return null;
        const number = /^\d+/.exec(example)?.[0];
        const label = example.slice(example.indexOf("@") + 1);
        if (number) this.#set({ nextExample: Number(number) });
        const known = find(this.st.examples, label);
        const start = known ?? this.st.nextExample;
        if (known === undefined)
          this.#set({
            nextExample: start + 1,
            examples:
              label === ""
                ? this.st.examples
                : { key: label, value: start, next: this.st.examples },
          });
        kinds = [{ kind: `Example ${delim}`, start }];
      } else if (hash !== undefined)
        kinds = [
          { kind: `Default ${close === "." ? "Default" : delim}`, start: 1 },
        ];
      else if (digits !== undefined)
        kinds = [{ kind: `Decimal ${delim}`, start: Number(digits) }];
      else {
        const side = lower !== undefined ? "Lower" : "Upper";
        const roman = romanNumeral(letters!.toUpperCase());
        kinds = [];
        if (letters!.toUpperCase() === "I")
          kinds.push({ kind: `${side}Roman ${delim}`, start: 1 });
        if (letters!.length === 1)
          kinds.push({
            kind: `${side}Alpha ${delim}`,
            start: letters!.toLowerCase().charCodeAt(0) - 96,
          });
        if (roman > 0)
          kinds.push({ kind: `${side}Roman ${delim}`, start: roman });
      }
      const got =
        like === null
          ? kinds[0]
          : hash !== undefined &&
              (close === "."
                ? /Period|Default$/.test(like)
                : like.endsWith(delim))
            ? { kind: like, start: 1 }
            : kinds.find((k) => k.kind === like);
      if (!got) return null;
      this.i += all.length;
      const spaces = this.#code_() === SP;
      if (!spaces && this.#code_() !== NL) return null;
      if (
        delim === "Period" &&
        spaces &&
        (got.kind.startsWith("UpperAlpha") ||
          (got.kind.startsWith("UpperRoman") &&
            [1, 5, 10, 50, 100, 500, 1000].includes(got.start)))
      ) {
        const next = this.#code_(this.i + 1);
        if (next !== NL && next !== SP) return null;
      }
      return this.#markerEnd() ? got : null;
    }) as { kind: string; start: number } | null;
  }
  #defListStart(): boolean {
    return this.#attempt(() => {
      let k = 0;
      while (k < 3 && this.#code_() === SP) {
        this.i++;
        k++;
      }
      if (this.#code_() !== 58 && this.#code_() !== 126) return false;
      this.i++;
      return this.#markerEnd();
    }) as boolean;
  }
  #listStart(): boolean {
    let k = this.i;
    if (this.#code_(k) === NL) k++;
    while (this.#code_(k) === SP) k++;
    const c = this.#code_(k);
    if (c === 42 || c === 43 || c === DASH) return this.#bulletListStart();
    if (c === 58 || c === 126) return this.#defListStart();
    if (
      isLower(c) ||
      isUpper(c) ||
      isDigit(c) ||
      c === LP ||
      c === 35 ||
      c === AT
    )
      return this.#orderedListStart(null) !== null;
    return false;
  }

  /** listItem: takes the lines of one item, and reads them as a text of their own. */
  #listItem(start: () => unknown, fourSpaces: boolean): Block | null {
    return this.#attempt(() => {
      const { inList } = this.st;
      this.#set({ inList: true });
      const from = this.i;
      if (!start()) return null;
      const indent = fourSpaces ? 4 : this.#column(this.i) - this.#column(from);
      const chunk = new Chunk(this.src);
      const take = (): boolean => {
        const line = this.#line();
        if (line === null) return false;
        chunk.slice(line.from, line.to + 1);
        return true;
      };
      if (!take()) return null;
      const blanks = () => {
        const at = this.i;
        const k = this.#blanklines();
        chunk.text("\n".repeat(k), at);
      };
      const closer = () =>
        this.#atHtmlCloser() ||
        (this.st.divs > 0 && this.#looks(() => this.#divFenceEnd()));
      for (;;) {
        if (
          this.#blankAt(this.i) >= 0 ||
          this.#looks(() => this.#listStart()) ||
          this.#looks(() => this.#codeBlockFenced())
        )
          break;
        if (
          this.#looks(() => {
            if (!this.#gobbleSpaces(indent)) return false;
            this.#skipSpaces();
            return this.#listStart();
          })
        )
          break;
        if (closer()) break;
        const at = this.i;
        this.#gobbleSpaces(indent);
        if (!take()) {
          this.i = at;
          break;
        }
      }
      blanks();
      // listContinuation
      for (;;) {
        const at = this.i;
        if (
          this.#blankAt(at) >= 0 ||
          closer() ||
          !this.#gobbleSpaces(indent) ||
          !take()
        ) {
          this.i = at;
          break;
        }
        for (;;) {
          const next = this.i;
          if (
            this.#blankAt(next) >= 0 ||
            closer() ||
            (!this.#gobbleSpaces(indent) &&
              this.#looks(() => this.#listStart())) ||
            !take()
          ) {
            this.i = next;
            break;
          }
        }
        blanks();
      }
      const src = chunk.done(this.src.depth, 1, this.#column(from));
      const blocks = this.within(src, true, () => this.blocks());
      this.#set({ inList });
      return { t: "Item", blocks };
    }) as Block | null;
  }
  #list(t: string, start: () => unknown, fourSpaces: boolean): Block | null {
    const items: Block[] = [];
    for (
      let item = this.#listItem(start, fourSpaces);
      item;
      item = this.#listItem(start, fourSpaces)
    )
      items.push(item);
    return items.length === 0 ? null : { t, blocks: items };
  }
  #orderedList(): Block | null {
    let first: { kind: string; start: number } | null = null;
    this.#looks(() => (first = this.#orderedListStart(null)));
    if (first === null) return null;
    const { kind, start } = first as { kind: string; start: number };
    if (this.st.inList && start !== 1) return null;
    return this.#list(
      "OrderedList",
      () => this.#orderedListStart(kind),
      kind.startsWith("Example"),
    );
  }

  #definitionList(): Block | null {
    // The line after the term, or the one after a blank line, starts with `:` or `~`.
    const end = this.s.indexOf("\n", this.i);
    if (end < 0) return null;
    let k = end + 1;
    while (this.#code_(k) === SP) k++;
    if (this.#code_(k) === NL) for (k++; this.#code_(k) === SP;) k++;
    if (this.#code_(k) !== 58 && this.#code_(k) !== 126) return null;
    return this.#attempt(() => {
      const ahead = this.#looks(() => {
        this.i = end + 1;
        this.#attempt(
          () => this.#blankline() && !this.#looks(() => this.#table()),
        );
        return this.#defListStart();
      });
      if (!ahead) return null;
      const blocks: Block[] = [];
      for (;;) {
        const item = this.#attempt(() => {
          const line = this.#line();
          if (line === null) return null;
          const src = new Chunk(this.src)
            .slice(line.from, line.to)
            .done(this.src.depth, 1, this.#column(line.from));
          const term = this.within(src, true, () => this.inlines());
          this.#blanklines();
          const list = this.#list(
            "Definition",
            () => this.#defListStart(),
            false,
          );
          this.#blanklines();
          return list && [{ t: "Term", inlines: term }, list];
        });
        if (item === false || item === null) break;
        blocks.push(...item);
      }
      return blocks.length === 0 ? null : { t: "DefinitionList", blocks };
    }) as Block | null;
  }

  // ---- definitions

  #noteBlock(): boolean {
    return this.#attempt(() => {
      const col = this.#column(this.i);
      if (!this.#skipNonindentSpaces()) return false;
      const ref = this.#noteMarker();
      if (ref === null || this.#code_() !== 58) return false;
      this.i++;
      this.#blankline();
      this.#indentSpaces();
      const chunk = new Chunk(this.src);
      const rawLines = (): boolean => {
        const first = this.#line();
        if (first === null) return false;
        chunk.slice(first.from, first.to + 1);
        for (;;) {
          const at = this.i;
          if (
            this.#blankAt(at) >= 0 ||
            (this.st.divs > 0 && this.#looks(() => this.#divFenceEnd()))
          )
            break;
          if (
            this.#looks(() => this.#skipNonindentSpaces() && this.#noteMarker())
          )
            break;
          this.#indentSpaces();
          const line = this.#line();
          if (line === null) {
            this.i = at;
            break;
          }
          chunk.slice(line.from, line.to + 1);
        }
        return true;
      };
      if (!rawLines()) return false;
      for (;;) {
        const at = this.i;
        if (this.#blanklines() === 0 || !this.#indentSpaces()) {
          this.i = at;
          break;
        }
        // Pandoc drops the number of blank lines between: `unlines` puts one after each part.
        chunk.text("\n", at);
        if (!rawLines()) {
          this.i = at;
          break;
        }
      }
      chunk.text("\n\n", this.i - 1);
      this.#blanklines();
      this.#keep++;
      const blocks = this.within(chunk.done(this.src.depth, 1, col), true, () =>
        this.blocks(),
      );
      this.#keep--;
      this.#set({ notes: { key: ref, value: blocks, next: this.st.notes } });
      return true;
    }) as boolean;
  }

  #referenceTitle(): boolean {
    return this.#attempt(() => {
      this.#skipSpaces();
      if (this.#code_() === NL) this.i++;
      this.#skipSpaces();
      return (
        this.#quotedTitle(DQ) ||
        this.#quotedTitle(SQ) ||
        this.#charsInBalanced(LP, RP, () => this.#litChar()) !== null
      );
    }) as boolean;
  }
  #referenceKey(): boolean {
    return this.#attempt(() => {
      if (!this.#skipNonindentSpaces() || this.#looks(() => this.cite([])))
        return false;
      const label = this.#reference();
      if (label === null || this.#code_() !== 58) return false;
      this.#content(label.from + 1, label.to - 1);
      this.i++;
      const gap = () => {
        this.#skipSpaces();
        if (this.#code_() === NL) this.i++;
        this.#skipSpaces();
      };
      gap();
      if (this.#code_() === LB) return false;
      let url = this.#litAngle();
      if (url === null) {
        const words: string[] = [];
        for (;;) {
          const word = this.#attempt(() => {
            this.#skipSpaces();
            if (
              this.#looks(() => this.#referenceTitle()) ||
              this.#looks(() => this.attributes()) ||
              this.#looks(() => this.#reference())
            )
              return null;
            let text = "";
            while (this.i < this.n && !isSpace(this.#code_())) {
              const part = this.#litChar();
              if (part === null) break;
              text += part;
            }
            return text === "" ? null : text;
          });
          if (word === false || word === null) break;
          words.push(word);
        }
        url = words.join(" ");
      }
      this.#referenceTitle();
      this.#attempt(() => (gap(), this.attributes()));
      if (this.#blanklines() === 0) return false;
      this.#set({
        keys: {
          key: toKey(this.s.slice(label.from, label.to)),
          value: url,
          next: this.st.keys,
        },
      });
      return true;
    }) as boolean;
  }

  // ---- divs, HTML and TeX

  #divHtml(): Block | null {
    return this.#attempt(() => {
      if (this.#htmlTag((t) => t.kind === "open" && t.name === "div") === null)
        return null;
      const { html } = this.st;
      this.#set({ html: "div" });
      this.#blanklines();
      const blocks: Block[] = [];
      const closer = (t: Tag) => t.kind === "close" && t.name === "div";
      while (this.i < this.n && !this.#looks(() => this.#htmlTag(closer))) {
        const block = this.#block();
        if (block === null) break;
        if (block !== EMPTY) blocks.push(block);
      }
      this.#htmlTag(closer);
      this.#set({ html });
      return { t: "Div", blocks };
    }) as Block | null;
  }
  #divFenced(): Block | null {
    return this.#attempt(() => {
      if (!this.#string(":::")) return null;
      while (this.#code_() === 58) this.i++;
      this.#skipSpaces();
      if (this.attributes() === null) {
        const from = this.i;
        while (this.i < this.n && !isSpaceChar(this.#code_())) this.i++;
        if (this.i === from) return null;
      }
      this.#skipSpaces();
      while (this.#code_() === 58) this.i++;
      if (!this.#blankline()) return null;
      this.#set({ divs: this.st.divs + 1 });
      const blocks: Block[] = [];
      while (this.i < this.n && !this.#looks(() => this.#divFenceEnd())) {
        const block = this.#block();
        if (block === null) break;
        if (block !== EMPTY) blocks.push(block);
      }
      this.#divFenceEnd();
      this.#set({ divs: this.st.divs - 1 });
      return { t: "Div", blocks };
    }) as Block | null;
  }
  #divFenceEnd(): boolean {
    return this.#attempt(() => {
      if (!this.#string(":::")) return false;
      while (this.#code_() === 58) this.i++;
      return this.#blanklines() > 0;
    }) as boolean;
  }

  #htmlBlock(): Block | null {
    return this.#attempt(() => {
      const open = this.#looks(() =>
        this.#htmlTag((t) => t.kind === "open" && isBlockTag(t)),
      );
      if (open && !this.#element(false)) return this.#rawHtmlBlocks();
      if (!open) {
        if (
          !this.#element(false) &&
          !this.#element(true) &&
          !this.#htmlTag(isBlockTag)
        )
          return null;
        this.#skipSpaces();
        this.#blanklines();
      }
      return { t: "RawBlock" };
    }) as Block | null;
  }
  /** rawVerbatimBlock, or with `any` strictHtmlBlock: a whole element without its Markdown. */
  #element(any: boolean): boolean {
    const end = elementEnd(
      this.s,
      this.i,
      any,
      any ? (t) => !isInlineTag(t) : (t) => VERBATIM.has(t.name),
    );
    if (end < 0) return false;
    this.i = end;
    return true;
  }
  #rawHtmlBlocks(): Block | null {
    const tag = this.#htmlTag((t) => t.kind === "open" && isBlockTag(t))!;
    const selfClosing = this.s.startsWith("/>", tag.end - 2);
    this.#skipSpaces();
    let indent = 0;
    if (this.#blankline())
      while (this.#code_() === SP) {
        this.i++;
        indent++;
      }
    const { html } = this.st;
    this.#set({ html: tag.name });
    const closer = (t: Tag) => t.kind === "close" && t.name === tag.name;
    const blocks: Block[] = [];
    if (!selfClosing && !VOID.has(tag.name))
      while (this.i < this.n) {
        const block = this.#attempt(() => {
          this.#gobbleAtMost(indent);
          return this.#looks(() => this.#htmlTag(closer))
            ? null
            : this.#block();
        });
        if (block === false || block === null) break;
        if (block !== EMPTY) blocks.push(block);
      }
    this.#attempt(() => (this.#gobbleAtMost(indent), this.#htmlTag(closer)));
    this.#set({ html });
    return { t: "Html", blocks };
  }

  #rawTeXBlock(): boolean {
    let some = false;
    // Blocks of ConTeXt, or blocks of LaTeX, but no mix of both.
    const one = rawConTeXt(this.s, this.i) >= 0 ? rawConTeXt : rawLaTeXBlock;
    for (;;) {
      const end = one(this.s, this.i);
      if (end < 0) return some;
      some = true;
      this.i = end;
      const at = this.i;
      this.#skipSpaces();
      if (this.#code_() === NL && this.#blankAt(this.i + 1) < 0) {
        this.i++;
        this.#skipSpaces();
      } else if (this.#code_() !== NL && this.i === at) continue;
    }
  }

  #lineBlock(): Block | null {
    return this.#attempt(() => {
      const lines: Block[] = [];
      const col = this.#column(this.i);
      for (;;) {
        const at = this.i;
        if (this.#code_() !== 124) break;
        this.i++;
        if (this.#blankline()) {
          lines.push({ t: "Line", inlines: [] });
          continue;
        }
        if (this.#code_() !== SP) {
          this.i = at;
          break;
        }
        this.i++;
        const chunk = new Chunk(this.src);
        while (this.#code_() === SP) chunk.text("\u00a0", this.i++);
        const line = this.#line();
        if (line === null) {
          this.i = at;
          break;
        }
        chunk.slice(line.from, line.to);
        while (this.#code_() === SP) {
          const from = this.i++;
          const next = this.#line();
          if (next === null) {
            this.i = from;
            break;
          }
          chunk.slice(from, next.to);
        }
        lines.push({
          t: "Line",
          inlines: this.within(chunk.done(this.src.depth, 1, col), true, () =>
            trim(this.inlines()),
          ),
        });
      }
      if (lines.length === 0) return null;
      this.#blanklines();
      return { t: "LineBlock", blocks: lines };
    }) as Block | null;
  }

  #yamlBlock(): boolean {
    return this.#attempt(() => {
      if (
        !this.#string("---") ||
        !this.#blankline() ||
        this.#blankAt(this.i) >= 0
      )
        return false;
      const from = this.i;
      for (;;) {
        const at = this.i;
        if ((this.#string("---") || this.#string("...")) && this.#blankline()) {
          // Pandoc reads the lines as YAML, and an object it must be. The first line that is no comment tells.
          const first = this.s
            .slice(from, at)
            .split("\n")
            .find((l) => l.trim() !== "" && !l.startsWith("#"));
          if (
            first !== undefined &&
            !/^(?:"[^"]*"|'[^']*'|[^\s:#][^:]*):(?:\s|$)/.test(first)
          )
            return false;
          this.#blanklines();
          return true;
        }
        this.i = at;
        if (this.#line() === null) return false;
      }
    }) as boolean;
  }
  titleBlock(): void {
    if (!this.ext.titleBlock || this.#code_() !== 37) return;
    for (let k = 0; k < 3 && this.#code_() === 37; k++) {
      this.#line();
      while (this.#code_() === SP && this.#blankAt(this.i) < 0) this.#line();
    }
    this.#blanklines();
  }

  // ---- tables

  #pipeSrc: Source | null = null;
  #pipeFrom = 0;
  #pipeAt = 0;
  /** The next `|` of the text, or -1. A search to the end of the note for each line would be quadratic. */
  #nextPipe(from: number): number {
    if (
      this.#pipeSrc !== this.src ||
      from < this.#pipeFrom ||
      (this.#pipeAt >= 0 && this.#pipeAt < from)
    ) {
      this.#pipeSrc = this.src;
      this.#pipeFrom = from;
      this.#pipeAt = this.s.indexOf("|", from);
    }
    return this.#pipeAt;
  }
  #mayStartTable(): boolean {
    const { s, n } = this;
    const end = s.indexOf("\n", this.i);
    const stop = end < 0 ? n : end;
    let k = this.i;
    while (this.#code_(k) === SP) k++;
    if ("-+|:Tt".includes(s[k] ?? "\0") && k < stop) return true;
    const pipe = this.#nextPipe(k);
    if (pipe >= 0 && pipe < stop) return true;
    k = stop + 1;
    while (this.#code_(k) === SP) k++;
    return k < n && "-+|:=".includes(s[k]!);
  }
  #table(): Block | null {
    return this.#attempt(() => {
      const blocks: Block[] = [];
      let caption = this.#tableCaption();
      const cells =
        this.#pipeTable() ??
        (this.ext.multilineTables ? this.#dashTable(true, false) : null) ??
        (this.ext.simpleTables
          ? (this.#dashTable(false, true) ?? this.#dashTable(false, false))
          : null) ??
        (this.ext.multilineTables ? this.#dashTable(true, true) : null) ??
        this.#gridTable();
      if (cells === null) return null;
      this.#blanklines();
      caption ??= this.#tableCaption();
      if (caption) blocks.push(caption);
      return { t: "Table", blocks: [...blocks, ...cells] };
    }) as Block | null;
  }
  #tableCaption(): Block | null {
    return this.#attempt(() => {
      if (!this.#skipNonindentSpaces()) return null;
      if (this.#code_() === 58) {
        this.i++;
        if (isPunctuation(this.#point())) return null;
      } else if (!this.#string("Table:") && !this.#string("table:"))
        return null;
      const end = () => (this.attributes(), this.#blanklines() > 0);
      const strict = () => (this.attributes(), this.#blanklines() > 0);
      const xs: Inline[] = [];
      while (!this.#looks(strict) && this.inline(xs));
      return end() ? { t: "Caption", inlines: trim(xs) } : null;
    }) as Block | null;
  }
  #cell(src: Source): Block {
    return this.within(src, true, () => ({
      t: "Cell",
      inlines: trim(this.inlines()),
    }));
  }
  #trimmed(start: number, end: number): Source {
    let from = start,
      to = end;
    while (from < to && isSpace(this.#code_(from))) from++;
    while (to > from && isSpace(this.#code_(to - 1))) to--;
    return new Chunk(this.src).slice(from, to).done(this.src.depth + 1);
  }

  #pipeRow(): { from: number; to: number }[] | null {
    const stop = this.s.indexOf("\n", this.i);
    const pipe = this.#nextPipe(this.i);
    if (pipe < 0 || (stop >= 0 && pipe > stop)) return null;
    return this.#attempt(() => {
      this.#skipSpaces();
      const open = this.#code_() === 124;
      if (open) this.i++;
      const cells: { from: number; to: number }[] = [];
      for (;;) {
        const from = this.i;
        for (;;) {
          const c = this.#code_();
          if (c === BQ && this.#code(null)) continue;
          if (c === 36 && this.#math(null)) continue;
          if (c === LT && this.#rawHtmlInline(null)) continue;
          if (c === BSL && (this.#escapedChar(null) || this.#rawTeX(null)))
            continue;
          if (c < 0 || c === 124 || c === NL) break;
          this.i++;
        }
        cells.push({ from, to: this.i });
        if (this.#code_() !== 124) break;
        this.i++;
      }
      // sepBy1: the pipe before an empty last cell is a separator, so the closing pipe leaves an empty cell.
      if (cells.length === 1 && !open) return null;
      return this.#blankline() ? cells : null;
    }) as { from: number; to: number }[] | null;
  }
  #pipeTable(): Block[] | null {
    const stop = this.s.indexOf("\n", this.i);
    const pipe = this.#nextPipe(this.i);
    if (pipe < 0 || (stop >= 0 && pipe > stop)) return null;
    return this.#attempt(() => {
      this.#gobbleAtMost(3);
      if (this.#code_() === SP) return null;
      const heads = this.#pipeRow();
      if (heads === null) return null;
      const m =
        /^ {0,3}(\|?) *:?-+:? *((?:[|+](?! *\n) *:?-+:? *)*)(\|?) *\n/.exec(
          this.s.slice(this.i, this.s.indexOf("\n", this.i) + 1),
        );
      if (!m || (m[2] === "" && m[1] === "" && m[3] === "")) return null;
      const columns = 1 + [...m[2]!.matchAll(/[|+]/g)].length;
      this.i += m[0].length;
      const rows = [heads];
      for (let row = this.#pipeRow(); row; row = this.#pipeRow())
        rows.push(row);
      return rows.flatMap((row) =>
        row
          .slice(0, columns)
          .map(({ from, to }) => this.#cell(this.#trimmed(from, to))),
      );
    }) as Block[] | null;
  }

  #dashes(): number[] | null {
    const m = /^ {0,3}(?! )(?:-+ *)+\n/.exec(
      this.s.slice(this.i, this.s.indexOf("\n", this.i) + 1),
    );
    if (!m) return null;
    this.i += m[0].length;
    const indices = [/^ */.exec(m[0])![0].length];
    for (const [run] of m[0].matchAll(/-+ */g))
      indices.push(indices.at(-1)! + run.length);
    return indices;
  }
  /** simpleTable and multilineTable: columns under a line of dashes. */
  #dashTable(multiline: boolean, headless: boolean): Block[] | null {
    return this.#attempt(() => {
      const heads: { from: number; to: number }[] = [];
      if (multiline && !headless) {
        if (this.#dashes() === null || this.#blankAt(this.i) >= 0) return null;
        while (!this.#looks(() => this.#dashes())) {
          const line = this.#line();
          if (line === null) return null;
          heads.push(line);
        }
        if (heads.length === 0) return null;
      } else if (!headless) {
        const line = this.#line();
        if (line === null) return null;
        heads.push(line);
      }
      const indices = this.#dashes();
      if (indices === null) return null;
      if (headless && this.s.indexOf("\n", this.i) < 0) return null;
      const cells: Block[] = [];
      const cut = indices.slice(0, -1);
      const row = (lines: { from: number; to: number }[]) => {
        const parts = lines.map(({ from, to }) =>
          splitByWidths(this.s.slice(from, to), cut)
            .slice(1)
            .map(([a, b]) => ({ from: from + a, to: from + b })),
        );
        for (let c = 0; c < cut.length; c++) {
          const chunk = new Chunk(this.src);
          for (const part of parts) {
            let { from, to } = part[c] ?? { from: 0, to: 0 };
            while (from < to && isSpace(this.#code_(from))) from++;
            while (to > from && isSpace(this.#code_(to - 1))) to--;
            chunk.slice(from, to);
            if (multiline) chunk.text("\n", to);
          }
          cells.push(this.#cell(chunk.done(this.src.depth + 1)));
        }
      };
      if (heads.length > 0) row(heads);
      const footer = () =>
        this.#attempt(
          () => this.#dashes() !== null && (this.#blanklines(), true),
        ) as boolean;
      const blank = () =>
        this.#blanklines() > 0 ||
        (this.st.divs > 0 && this.#looks(() => this.#divFenceEnd()));
      let rows = 0;
      for (;;) {
        const lines: { from: number; to: number }[] = [];
        while (!this.#looks(blank) && !this.#looks(footer)) {
          const line = this.#line();
          if (line === null) break;
          lines.push(line);
          if (!multiline) break;
        }
        if (lines.length === 0) break;
        rows++;
        row(lines);
        if (multiline && this.#blanklines() === 0) break;
      }
      if (rows === 0) return null;
      if (!(footer() || (!multiline && !headless && blank()))) return null;
      return cells;
    }) as Block[] | null;
  }

  #gridTable(): Block[] | null {
    let k = this.i;
    while (k < this.i + 3 && this.#code_(k) === SP) k++;
    if (this.#code_(k) !== 43) return null;
    const indent = k - this.i;
    return this.#attempt(() => {
      const lines: { from: number; to: number }[] = [];
      for (;;) {
        const at = this.i;
        if (
          !this.#gobbleSpaces(indent) ||
          (this.#code_() !== 43 && this.#code_() !== 124)
        ) {
          this.i = at;
          break;
        }
        const line = this.#line();
        if (line === null) break;
        lines.push(line);
      }
      const cells = gridRows(
        lines.map(({ from, to }) => this.s.slice(from, to)),
      );
      if (cells === null) return null;
      this.#blanklines();
      return cells.map((cell) => {
        const parts = cell.map(({ row, from, to }) => {
          const line = lines[row]!;
          const end =
            line.from +
            from +
            this.s.slice(line.from + from, line.from + to).trimEnd().length;
          return { from: line.from + from, to: end };
        });
        const lead = parts.every(
          ({ from, to }) => from === to || this.#code_(from) === SP,
        );
        const chunk = new Chunk(this.src);
        for (const { from, to } of parts)
          chunk.slice(lead && from < to ? from + 1 : from, to).text("\n", to);
        chunk.text("\n", parts.at(-1)?.to ?? 0);
        return {
          t: "Cell",
          blocks: this.within(chunk.done(this.src.depth), true, () =>
            this.blocks(),
          ),
        };
      });
    }) as Block[] | null;
  }
}

const isText = (x: Inline): boolean => {
  switch (x.t) {
    case "Str":
    case "Space":
    case "SoftBreak":
    case "LineBreak":
    case "Code":
    case "Math":
    case "RawInline":
      return true;
    case "Emph":
    case "Strong":
    case "Strikeout":
    case "Superscript":
    case "Subscript":
    case "SingleQuoted":
    case "DoubleQuoted":
    case "Underline":
    case "SmallCaps":
    case "Mark":
    case "Span":
    case "Link":
    case "Image":
      return x.c.length === 0;
    default:
      return false;
  }
};
const EMPTY: Block = { t: "Empty" };
const CODE: Block = { t: "CodeBlock" };

const spanType = (classes: string[]) =>
  classes.includes("smallcaps")
    ? "SmallCaps"
    : classes.includes("ul") || classes.includes("underline")
      ? "Underline"
      : classes.includes("mark")
        ? "Mark"
        : "Span";

/** toKey: a label without its brackets, in lower case, with single spaces. */
export function toKey(raw: string): string {
  const inner =
    raw.startsWith("[") && raw.endsWith("]") && raw.length > 1
      ? raw.slice(1, -1)
      : raw;
  return inner.toLowerCase().split(/\s+/).filter(Boolean).join(" ");
}

export function romanNumeral(s: string): number {
  const m = /^(M*)(CM)?(D?)(CD)?(C*)(XC)?(L?)(XL)?(X*)(IX)?(V?)(IV)?(I*)$/.exec(
    s,
  );
  if (!m || s === "") return 0;
  const worth = [1000, 900, 500, 400, 100, 90, 50, 40, 10, 9, 5, 4, 1];
  return worth.reduce(
    (sum, w, i) =>
      sum +
      (m[i + 1]
        ? w * (i === 0 || i === 4 || i === 8 || i === 12 ? m[i + 1]!.length : 1)
        : 0),
    0,
  );
}
