// A port of Pandoc 3.15's Text/Pandoc/Citeproc/Locator.hs: the locator at the start of a suffix. The terms are those of locales-en-US.
import type { Inline } from "./ast.ts";
import { isDigit, isPunctuation, isSpace } from "./chars.ts";
import { romanNumeral } from "./parser.ts";
import { LOCATOR_TERMS } from "./terms.ts";

export interface Locator {
  readonly label: string;
  readonly value: string;
}

type Got = readonly [digits: boolean, text: string];

/** splitStrWhen: each blank and each punctuation mark but `:` is a token of its own. */
function split(inlines: Inline[]): Inline[] {
  const out: Inline[] = [];
  for (const x of inlines) {
    if (x.t !== "Str") {
      out.push(x);
      continue;
    }
    let run = "";
    const flush = () => {
      if (run !== "") out.push({ t: "Str", c: run });
      run = "";
    };
    for (const ch of x.c) {
      const c = ch.codePointAt(0)!;
      if (isSpace(c) || (c !== 58 && isPunctuation(c))) {
        flush();
        out.push({ t: "Str", c: ch });
      } else run += ch;
    }
    flush();
  }
  return out;
}

export function stringify(x: Inline): string {
  switch (x.t) {
    case "Str":
    case "Code":
    case "Math":
      return x.c;
    case "Space":
    case "SoftBreak":
    case "LineBreak":
      return " ";
    case "SingleQuoted":
      return `‘${x.c.map(stringify).join("")}’`;
    case "DoubleQuoted":
      return `“${x.c.map(stringify).join("")}”`;
    case "RawInline":
    case "Note":
      return "";
    case "Cite":
      return x.raw;
    default:
      return "c" in x ? x.c.map(stringify).join("") : "";
  }
}
const TAGS: Partial<Record<Inline["t"], [string, string]>> = {
  Emph: ["<i>", "</i>"],
  Underline: ["<u>", "</u>"],
  Strong: ["<b>", "</b>"],
  Superscript: ["<sup>", "</sup>"],
  Subscript: ["<sub>", "</sub>"],
  SmallCaps: ['<span style="font-variant:small-caps;">', "</span>"],
  SingleQuoted: ["'", "'"],
  DoubleQuoted: ['"', '"'],
  Mark: ['<span class="mark">', "</span>"],
};
function jsonify(x: Inline): string {
  const tag = TAGS[x.t];
  if (!("c" in x) || typeof x.c === "string" || x.t === "Note")
    return stringify(x);
  return (tag?.[0] ?? "") + x.c.map(jsonify).join("") + (tag?.[1] ?? "");
}

const char = (x: Inline | undefined): number => {
  if (x?.t !== "Str") return -1;
  const c = x.c.codePointAt(0) ?? -1;
  return x.c.length === (c > 0xffff ? 2 : 1) ? c : -1;
};
const spacey = (x: Inline | undefined) =>
  x !== undefined &&
  (x.t === "Space" ||
    x.t === "SoftBreak" ||
    (x.t === "Str" && x.c === "\u00a0"));
const punct = (x: Inline | undefined) => {
  const c = char(x);
  return c >= 0 && c !== 45 && c !== 0x2013 && c !== 58 && isPunctuation(c);
};
const PAIRS: Record<number, number> = { 40: 41, 91: 93, 123: 125 };

class Reader {
  readonly xs: Inline[];
  i = 0;
  constructor(xs: Inline[]) {
    this.xs = xs;
  }
  #attempt<T>(f: () => T | null): T | null {
    const at = this.i;
    const r = f();
    if (r === null) this.i = at;
    return r;
  }
  read(): Locator | null {
    if (char(this.xs[this.i]) === 44) this.i++;
    if (spacey(this.xs[this.i])) this.i++;
    const got = this.#delimited() ?? this.#integrated();
    return got && got.label === "" && got.value === "" ? null : got;
  }
  #delimited(): Locator | null {
    return this.#attempt(() => {
      if (char(this.xs[this.i]) !== 123) return null;
      this.i++;
      while (spacey(this.xs[this.i])) this.i++;
      const label =
        this.#label(() => this.i++ < this.xs.length) ??
        (isDigit(char(this.xs[this.i])) ? "page" : "");
      let value = "";
      for (;;) {
        const got = this.#balanced([123, 91], () =>
          this.i < this.xs.length ? [true, jsonify(this.xs[this.i++]!)] : null,
        );
        if (!got) break;
        value += got[1];
      }
      if (char(this.xs[this.i]) !== 125) return null;
      this.i++;
      return { label, value };
    });
  }
  #integrated(): Locator | null {
    return this.#attempt(() => {
      const labelled = this.#label(() => this.#word(true)?.[0] === true);
      const implicit = labelled === null;
      if (implicit) {
        const at = this.i;
        const first = this.#word(true);
        this.i = at;
        if (!first || !/[0-9]/.test(first[1])) return null;
      }
      const next = (first: boolean): string | null =>
        this.#attempt(() => {
          const got = this.#word(first);
          return got && (implicit ? /[0-9]/.test(got[1]) : got[0])
            ? got[1]
            : null;
        });
      let value = next(!implicit);
      if (value === null) return null;
      for (let more = next(false); more !== null; more = next(false))
        value += more;
      return { label: labelled ?? "page", value };
    });
  }
  /** pLocatorLabel': the longest term that ends where `limit` starts to match. */
  #label(limit: () => boolean): string | null {
    const stops = (at: number) => {
      this.i = at;
      const ok = limit();
      this.i = at;
      return ok;
    };
    const go = (
      from: number,
      text: string,
    ): { end: number; label: string } | null => {
      if (from >= this.xs.length) return null;
      let end = from + 1;
      let s = text + stringify(this.xs[from]!);
      while (!stops(end)) {
        if (end >= this.xs.length) return null;
        s += stringify(this.xs[end++]!);
      }
      const longer = go(end, s);
      if (longer) return longer;
      const label = LOCATOR_TERMS.get(s.trim().toLowerCase());
      return label === undefined ? null : { end, label };
    };
    const at = this.i;
    const got = go(at, "");
    this.i = got ? got.end : at;
    return got ? got.label : null;
  }
  #word(first: boolean): Got | null {
    return this.#attempt(() => {
      let before = "";
      const c = char(this.xs[this.i]);
      if (!first && (c === 44 || c === 59)) {
        this.i++;
        before = String.fromCharCode(c);
      }
      if (spacey(this.xs[this.i])) {
        this.i++;
        before += " ";
      }
      const got = this.#balanced([40, 91, 123], () => this.#pages());
      return got && ([got[0], before + got[1]] as const);
    });
  }
  #balanced(opens: number[], one: () => Got | null): Got | null {
    const isBrace = (c: number) => opens.some((o) => o === c || PAIRS[o] === c);
    const except = () =>
      this.#attempt(() => (isBrace(char(this.xs[this.i])) ? null : one()));
    const surround = (k: number): Got | null => {
      if (k < 0) return except();
      const open = opens[k]!;
      return (
        this.#attempt((): Got | null => {
          if (char(this.xs[this.i]) !== open) return null;
          this.i++;
          const inner = surround(k - 1) ?? ([false, ""] as const);
          if (char(this.xs[this.i]) !== PAIRS[open]) return null;
          this.i++;
          return [
            inner[0],
            String.fromCharCode(open) +
              inner[1] +
              String.fromCharCode(PAIRS[open]),
          ];
        }) ?? surround(k - 1)
      );
    };
    let digits = false;
    let text: string | null = null;
    for (
      let got = surround(opens.length - 1);
      got;
      got = surround(opens.length - 1)
    ) {
      digits ||= got[0];
      text = (text ?? "") + got[1];
    }
    return text === null ? null : [digits, text];
  }
  #pages(): Got | null {
    const dotted = () =>
      this.#attempt((): Got | null => {
        if (char(this.xs[this.i]) !== 46) return null;
        this.i++;
        const got = this.#unit();
        return got && [got[0], `.${got[1]}`];
      });
    const first = this.#unit();
    if (!first) return dotted();
    let [digits, text] = first;
    for (let got = dotted(); got; got = dotted()) {
      digits ||= got[0];
      text += got[1];
    }
    return [digits, text];
  }
  #unit(): Got | null {
    const x = this.xs[this.i];
    if (x?.t === "Str" && romanNumeral(x.c.toUpperCase()) > 0) {
      this.i++;
      return [true, x.c];
    }
    let text = "";
    const from = this.i;
    while (
      this.i < this.xs.length &&
      !spacey(this.xs[this.i]) &&
      !punct(this.xs[this.i]) &&
      this.xs[this.i]!.t !== "Math"
    )
      text += stringify(this.xs[this.i++]!);
    return this.i === from ? null : [/[0-9]/.test(text), text];
  }
}

/** parseLocator: the locator, and the rest of the suffix. */
export function parseLocator(suffix: Inline[]): {
  locator: Locator | null;
  rest: Inline[];
} {
  const xs = split(suffix);
  if (xs.length === 0) return { locator: null, rest: [] };
  const reader = new Reader(xs);
  const locator = reader.read();
  const rest = xs.slice(reader.i);
  const [head] = rest;
  if (
    locator ||
    !head ||
    head.t === "Space" ||
    (head.t === "Str" && isPunctuation(head.c.codePointAt(0) ?? 0))
  )
    return { locator, rest };
  return { locator, rest: [{ t: "Str", c: "," }, { t: "Space" }, ...rest] };
}
