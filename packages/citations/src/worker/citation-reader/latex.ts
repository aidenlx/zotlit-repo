// Where a raw TeX command ends. Pandoc runs its whole LaTeX reader for this (Readers/LaTeX.hs, 200 commands with parsers of their own,
// and macros). Here the general rule is ported, with a table of the commands that take their arguments in another way.
import { isAlnum, isLetter } from "./chars.ts";
import { BLOCK_COMMANDS } from "./tables.ts";

const blank = (c: number) => c === 32 || c === 9;

class Tex {
  readonly s: string;
  i: number;
  constructor(s: string, i: number) {
    this.s = s;
    this.i = i;
  }
  c(k = this.i): number {
    return k < this.s.length ? this.s.charCodeAt(k) : -1;
  }
  /** One token: moves after it. */
  token(): boolean {
    const c = this.c();
    if (c < 0) return false;
    if (c === 92) {
      const d = this.s.codePointAt(this.i + 1) ?? -1;
      this.i++;
      if (isLetter(d)) this.name();
      else this.i += d > 0xffff ? 2 : 1;
    } else if (c === 37) while (this.c() >= 0 && this.c() !== 10) this.i++;
    else {
      const p = this.s.codePointAt(this.i)!;
      if (isAlnum(p)) this.word();
      else this.i += p > 0xffff ? 2 : 1;
    }
    return true;
  }
  word(): string {
    const from = this.i;
    for (;;) {
      const p = this.s.codePointAt(this.i) ?? -1;
      if (p < 0 || !isAlnum(p)) return this.s.slice(from, this.i);
      this.i += p > 0xffff ? 2 : 1;
    }
  }
  /** The letters of a control sequence, and the blanks that belong to it. */
  name(): string {
    const from = this.i;
    for (;;) {
      const p = this.s.codePointAt(this.i) ?? -1;
      if (p < 0 || !isLetter(p)) break;
      this.i += p > 0xffff ? 2 : 1;
    }
    const name = this.s.slice(from, this.i);
    while (blank(this.c())) this.i++;
    return name;
  }
  #blanks(): void {
    while (blank(this.c()) || this.c() === 37) this.token();
  }
  sp(): void {
    this.#blanks();
    if (
      this.c() === 10 &&
      !/^\n[ \t]*\n/.test(this.s.slice(this.i, this.i + 80))
    ) {
      this.i++;
      this.#blanks();
    }
  }
  spaces(): void {
    while (blank(this.c()) || this.c() === 37 || this.c() === 10) this.token();
  }
  attempt(f: () => boolean): boolean {
    const at = this.i;
    if (f()) return true;
    this.i = at;
    return false;
  }
  bracedNoSp(): boolean {
    return this.attempt(() => {
      if (this.c() !== 123) return false;
      this.i++;
      for (let depth = 1; depth > 0;) {
        const c = this.c();
        if (c === 123) depth++;
        else if (c === 125) depth--;
        if (!this.token()) return false;
      }
      return true;
    });
  }
  braced(): boolean {
    return this.attempt(() => (this.sp(), this.bracedNoSp()));
  }
  rawopt(): boolean {
    return this.attempt(() => {
      this.sp();
      if (this.c() !== 91) return false;
      this.i++;
      while (this.c() !== 93)
        if (!this.bracedNoSp() && !this.token()) return false;
      this.i++;
      this.sp();
      return true;
    });
  }
  overlay(): boolean {
    if (this.c() !== 60) return false;
    const m = /^<([\p{L}\p{N} \t\-+@|:,]*)>/u.exec(
      this.s.slice(this.i, this.i + 80),
    );
    if (
      !m ||
      (/^\p{L}*$/u.test(m[1]!) &&
        ![
          "beamer",
          "presentation",
          "trans",
          "handout",
          "article",
          "second",
        ].includes(m[1]!))
    )
      return false;
    this.i += m[0].length;
    return true;
  }
  skipopts(): void {
    while (this.overlay() || this.rawopt());
  }
  dimen(): boolean {
    return this.attempt(() => {
      this.sp();
      if (this.c() === 61) this.i++;
      while (
        this.attempt(
          () => (
            this.sp(),
            (this.c() === 45 || this.c() === 43) && ++this.i > 0
          ),
        )
      );
      const m = /^(\d[\p{L}\p{N}]*)?(\.[\p{L}\p{N}]+)?/u.exec(
        this.s.slice(this.i, this.i + 80),
      )!;
      const [, digits, rest] = /^([\d.]*)(.*)$/su.exec(m[0])!;
      if (digits === "") return false;
      this.i += m[0].length;
      return (
        rest === "" ||
        /^(?:true)?(?:pt|pc|in|bp|cm|mm|dd|cc|sp|ex|em|mu|px)$/.test(rest!)
      );
    });
  }
  /** tok: a group, a command, or one character. */
  tok(): boolean {
    return this.attempt(() => {
      this.spaces();
      if (this.c() === 123) return this.group();
      if (this.c() === 92) return this.command();
      const c = this.c();
      if (c < 0 || c === 125 || "#$%&~_^".includes(String.fromCharCode(c)))
        return false;
      this.i += (this.s.codePointAt(this.i) ?? 0) > 0xffff ? 2 : 1;
      return true;
    });
  }
  /** A group that Pandoc can read as inlines: no paragraph break. */
  group(): boolean {
    const from = this.i;
    if (!this.bracedNoSp()) return false;
    return !/\n[ \t]*\n/.test(this.s.slice(from, this.i));
  }
  general(): boolean {
    this.skipopts();
    this.dimen();
    while (this.bracedNoSp());
    return true;
  }
  environment(): string | null {
    // After `\begin`.
    if (!this.braced()) return null;
    const name = this.s.slice(
      this.s.lastIndexOf("{", this.i - 1) + 1,
      this.i - 1,
    );
    const mark = new RegExp(
      String.raw`\\(begin|end)[ \t]*\{${name.replaceAll(/[*.\\$^]/g, String.raw`\$&`)}\}`,
      "g",
    );
    mark.lastIndex = this.i;
    let depth = 1;
    for (let m = mark.exec(this.s); m; m = mark.exec(this.s)) {
      depth += m[1] === "begin" ? 1 : -1;
      if (depth === 0) {
        this.i = mark.lastIndex;
        return name;
      }
    }
    return null;
  }
  macro(name: string): boolean {
    this.i += this.c() === 42 ? 1 : 0;
    const target = () =>
      this.braced() ||
      this.attempt(() => (this.sp(), this.c() === 92 && this.token()));
    if (/environment$|Environment$/.test(name)) {
      if (!this.braced()) return false;
      if (/^New|^Renew|^Provide|^Declare/.test(name)) {
        if (!this.braced()) return false;
      } else while (this.rawopt());
      return this.braced() && this.braced();
    }
    if (/^(?:let)$/.test(name)) {
      if (!target()) return false;
      this.sp();
      if (this.c() === 61) {
        this.i++;
        this.sp();
      }
      return this.token();
    }
    if (name.endsWith("def")) {
      if (!target()) return false;
      while (this.c() !== 123) if (!this.token()) return false;
      return this.bracedNoSp();
    }
    if (name === "newif" || name.endsWith("Copy"))
      return target() && (name === "newif" || target());
    if (!target()) return false;
    if (name.endsWith("DocumentCommand")) return this.braced() && this.braced();
    while (this.rawopt());
    return this.braced();
  }
  /** One inline: a command at a backslash. */
  command(): boolean {
    const d = this.s.codePointAt(this.i + 1) ?? -1;
    if (!isLetter(d)) {
      const c = this.c(this.i + 1);
      if (c === 40 || c === 91) {
        const end = this.s.indexOf(c === 40 ? "\\)" : "\\]", this.i + 2);
        if (end < 0) return false;
        this.i = end + 2;
        return true;
      }
      this.token();
      return !"`'^~\".=|".includes(String.fromCharCode(c)) || this.tok();
    }
    this.i++;
    const name = this.name();
    if (MACROS.has(name)) return this.macro(name);
    if (name === "begin") {
      const env = this.environment();
      return env !== null && INLINE_ENVIRONMENTS.has(env);
    }
    if (
      name === "end" ||
      name === "and" ||
      name === "egroup" ||
      name === "endgroup"
    )
      return false;
    if (name === "bgroup" || name === "begingroup") {
      const end = this.s.indexOf(`\\e${name.slice(1)}`, this.i);
      if (name === "bgroup" ? end < 0 : true) return false;
      this.i = end + 7;
      return true;
    }
    if (this.c() === 42) {
      this.i++;
      this.sp();
    }
    this.overlay();
    const shape = SHAPES.get(name);
    if (shape === undefined)
      return !BLOCK_COMMANDS.has(name) || INLINE.has(name)
        ? this.general()
        : false;
    for (const part of shape)
      switch (part) {
        case "o":
          this.skipopts();
          break;
        case "t":
          if (!this.tok()) return false;
          break;
        case "b":
          if (!this.braced()) return false;
          break;
        case "d":
          this.dimen();
          break;
        case "*":
          while (this.#inlineToken());
          break;
        case "v": {
          const q = this.c();
          const end = this.s.indexOf(String.fromCharCode(q), this.i + 1);
          if (q < 0 || end < 0 || this.s.slice(this.i, end).includes("\n"))
            return false;
          this.i = end + 1;
          break;
        }
        case "c": {
          do {
            this.skipopts();
            if (!this.braced()) return false;
          } while (name.endsWith("s") && this.#looksOpen());
        }
      }
    return true;
  }
  #looksOpen(): boolean {
    const at = this.i;
    this.sp();
    const c = this.c();
    this.i = at;
    return c === 91 || c === 123;
  }
  /** A step of `inlines` in LaTeX, for a font declaration such as `\bf`. */
  #inlineToken(): boolean {
    const c = this.c();
    if (c < 0 || c === 125) return false;
    if (c === 10) {
      if (/^\n[ \t]*\n/.test(this.s.slice(this.i, this.i + 80))) return false;
      this.i++;
      return true;
    }
    if (c === 123) return this.group();
    if (c === 92) return this.attempt(() => this.command());
    return this.token();
  }
}

const words = (s: string) => s.split(" ");
const MACROS = new Set(
  words(
    "let edef xdef def gdef newif newcommand renewcommand providecommand algnewcommand algrenewcommand DeclareMathOperator DeclareRobustCommand NewDocumentCommand RenewDocumentCommand ProvideDocumentCommand DeclareDocumentCommand NewExpandableDocumentCommand RenewExpandableDocumentCommand ProvideExpandableDocumentCommand DeclareExpandableDocumentCommand NewDocumentEnvironment RenewDocumentEnvironment ProvideDocumentEnvironment DeclareDocumentEnvironment NewCommandCopy RenewCommandCopy DeclareCommandCopy NewEnvironmentCopy RenewEnvironmentCopy DeclareEnvironmentCopy newenvironment renewenvironment provideenvironment",
  ),
);
const INLINE_ENVIRONMENTS = new Set(
  [
    "displaymath",
    "math",
    "equation",
    "gather",
    "multline",
    "eqnarray",
    "align",
    "alignat",
    "flalign",
    "dmath",
    "dgroup",
    "darray",
    "subequations",
  ].flatMap((x) => [x, `${x}*`]),
);
const INLINE = new Set(
  words(
    "index hspace vspace noindent newpage clearpage pagebreak markboth markright markleft",
  ),
);
const SHAPES = new Map<string, string>();
const shape = (parts: string, names: string) =>
  words(names).forEach((name) => SHAPES.set(name, parts));
shape(
  "t",
  "emph textit textsl textsc textsf textmd textrm textup textbf textnormal texttt textsuperscript textsubscript underline mbox hbox nohyphens textnhtt st ul hl sout uline pandocbounded passthrough MakeUppercase MakeTextUppercase uppercase MakeLowercase MakeTextLowercase lowercase MakeTitlecase NoCaseChange mkbibquote mkbibemph mkbibitalic mkbibbold mkbibparens mkbibbrackets autocap enquote H b c G h d f r t U v u k textogonekcentered newtie textcircled",
);
shape("ot", "alert footnote thanks centerline");
shape("tt", "texorpdfstring");
shape("bt", "href textcolor colorbox hypertarget foreignlanguage");
shape(
  "b",
  "url nolinkurl path label ref cref Cref vref eqref autoref RN Rn bibstring ensuremath footnotetext",
);
shape(
  "ob",
  "includegraphics includesvg input hyperref gls Gls ac acf acs acl acrlong acrshort acrfull",
);
shape(
  "c",
  "cite Cite citep citeal citealp autocite smartcite footcite parencite supercite footcitetext citeyearpar citeyear textcite citet citealt textcites cites autocites footcites parencites supercites Autocite Smartcite Footcite Parencite Supercite Citeyear Textcite Textcites Cites Autocites Footcites Parencites Supercites nocite citeauthor",
);
shape("v", "verb Verb");
shape("ov", "lstinline");
shape(
  "",
  "strut newline NoValue BooleanTrue BooleanFalse today c_ampersand_str pounds euro copyright textasciicircum textasciitilde textbullet textcopyright textdagger textdegree textdollar textparagraph textregistered textsection textsterling textyen aa AA ss o O L l ae AE oe OE i j ldots vdots dots mdots sim sep P S qed lq rq textquoteleft textquoteright textquotedblleft textquotedblright ps TeX LaTeX bar textless textgreater textbackslash backslash slash glq grq glqq grqq flq frq flqq frqq dq guillemetleft guillemotleft guillemetright guillemotright guilsinglleft guilsinglright quotedblbase quotesinglbase textquotedbl figurename prefacename refname bibname chaptername partname contentsname listfigurename listtablename indexname abstractname tablename pagename seename seealsoname proofname glossaryname adddot adddotspace addabbrvspace hyphen hfil hfill vfil vfill hfilneg vfilneg noindent newpage clearpage tiny scriptsize footnotesize small normalsize large Large LARGE huge Huge",
);
shape(
  "*",
  "em it sl bf tt ttfamily rm itshape slshape scshape bfseries nhttfamily",
);

/** The end of the raw TeX at the backslash `i`, or -1. */
export function rawLaTeXInline(s: string, i: number): number {
  if (!isLetter(s.codePointAt(i + 1) ?? -1)) return -1;
  if (rawConTeXt(s, i) >= 0) return -1;
  const tex = new Tex(s, i);
  if (!tex.command()) return -1;
  while (s.startsWith("{}", tex.i)) tex.i += 2;
  return tex.i;
}

export function rawConTeXt(s: string, i: number): number {
  if (!s.startsWith("\\start", i)) return -1;
  const m = /^\\start(\[[\p{L}\p{N} \t]*\]|\p{L}+)/u.exec(s.slice(i, i + 200));
  if (!m) return -1;
  const end = s.indexOf(`\\stop${m[1]}`, i);
  return end < 0 ? -1 : end + 5 + m[1]!.length;
}

/** The end of one raw LaTeX block at `i`, or -1. */
export function rawLaTeXBlock(s: string, i: number): number {
  if (s.charCodeAt(i) !== 92 || !isLetter(s.codePointAt(i + 1) ?? -1))
    return -1;
  const tex = new Tex(s, i + 1);
  return block(tex) ? tex.i : -1;
}
function block(tex: Tex): boolean {
  const name = tex.name();
  if (MACROS.has(name)) return tex.macro(name);
  if (name === "begin") {
    const env = tex.environment();
    if (env === "document") tex.i = tex.s.length;
    return env !== null && !INLINE_ENVIRONMENTS.has(env);
  }
  if (
    ["end", "and", "bgroup", "egroup", "begingroup", "endgroup"].includes(name)
  )
    return false;
  if (["include", "input", "subfile", "usepackage"].includes(name))
    return (tex.skipopts(), tex.braced());
  if (tex.c() === 42) {
    tex.i++;
    tex.sp();
  }
  if (BLOCK_COMMANDS.has(name) && !BOXES.has(name)) return tex.general();
  if (INLINE.has(name) || SHAPES.has(name) || BOXES.has(name)) return false;
  // Pandoc's heuristic: an unknown command is a block when only commands follow it on the line.
  tex.general();
  for (;;) {
    if (
      /^[ \t]*\n/.test(tex.s.slice(tex.i, tex.i + 80)) ||
      tex.s.startsWith("\\start", tex.i)
    )
      return true;
    if (tex.c() !== 92 || !isLetter(tex.s.codePointAt(tex.i + 1) ?? -1))
      return false;
    const at = tex.i++;
    if (!block(tex)) {
      tex.i = at;
      return false;
    }
  }
}
const BOXES = new Set(
  words(
    "parbox vbox hbox mbox resizebox scalebox rotatebox reflectbox adjustbox rule centerline textcolor colorbox hypertarget texttt underline textit textbf emph iftoggle",
  ),
);

export interface Macro {
  body: string;
  parameters: number;
}
export function macroDefinition(raw: string) {
  const match =
    /^\\(?:def|(?:re)?newcommand\*?)\s*\{?\\(\p{L}+)\}?(?:((?:#[1-9])*)|\[([1-9])\])\s*\{([\s\S]*)\}$/u.exec(
      raw,
    );
  if (!match) return null;
  return {
    key: match[1]!,
    value: {
      body: match[4]!,
      parameters: match[3] ? Number(match[3]) : match[2]!.length / 2,
    },
  };
}
export function expandMacro(raw: string, macro: Macro) {
  const tex = new Tex(raw, 1);
  const name = tex.name();
  const args: string[] = [];
  for (let i = 0; i < macro.parameters; i++) {
    tex.sp();
    const start = tex.i;
    if (!tex.bracedNoSp()) return raw;
    args.push(raw.slice(start + 1, tex.i - 1));
  }
  const tail =
    macro.parameters === 0 ? raw.slice(name.length + 1) : raw.slice(tex.i);
  return (
    macro.body.replaceAll(
      /#[1-9]/g,
      (token) => args[Number(token[1]) - 1] ?? token,
    ) + tail
  );
}
