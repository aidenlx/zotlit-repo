function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const WORDS = [
  "see",
  "also",
  "cf.",
  "e.g.",
  "the work",
  "and",
  "page",
  "a",
  "1999",
  "其他",
  "naïve",
  "x",
  "Dr.",
  "in 3 parts",
];
const KEYS = [
  "K",
  "doe2020",
  "Smith:2019a",
  "a_b-c",
  "foo.bar",
  "wang王2021",
  "x/y",
  "k1",
];
const LOC = [
  "p. 3",
  "pp. 33-35",
  "chap. 4",
  "ch. 2, sec. 3",
  "33",
  "{p. 3}",
  "{pp. iv, vi-xi}",
  "p. 3 and passim",
  "sec. IV(a)",
  "vol. 2:33",
  "fig. 1a",
  "¶ 3",
  "§ 4",
  "p.3",
  "{ch. 4} more",
  "12--15",
  "p. *3*",
];

const F = {
  plain: (r) => r.word(),
  emphasis: (r) =>
    r.of(["*", "**", "_", "__", "***", "~~"], (m) =>
      r.pick([
        `${m}${r.in()}${m}`,
        `${m}${r.in()}`,
        `${r.word()}${m}`,
        `${m} ${r.word()} ${m}`,
        `a${m}b${m}`,
        `${m}${r.word()}`,
      ]),
    ),
  code: (r) =>
    r.pick([
      "`x`",
      "`a;b`",
      "`]`",
      "`[`",
      "``a`b``",
      "`@K`",
      "`",
      "`a b",
      "`x`{.r}",
      "`a [@b] c`",
    ]),
  math: (r) =>
    r.pick([
      "$x$",
      "$a;b$",
      "$]$",
      "$[1$",
      "$x_{i}$",
      "$$x$$",
      "$5 and $6",
      "$ x$",
      "$",
      "\\$x$",
      "$a@b$",
      "\\(x\\)",
      "$x$1",
    ]),
  link: (r) =>
    r.pick([
      `[${r.in()}](u)`,
      `[${r.word()}](u "t;]")`,
      `[${r.word()}][r]`,
      `[r]`,
      `![${r.in()}](i.png)`,
      "<http://a.b/c>",
      "http://a.b/c;d",
      "https://x.org/@user",
      "me@x.org",
      `[${r.in()}](u`,
      "[r][]",
      "![a](b)",
      `[${r.word()}]{.c}`,
      `[${r.in()}][${r.word()}]`,
      "[see](u) ",
    ]),
  footnote: (r) =>
    r.pick([
      "[^1]",
      "[^n]",
      `^[${r.in()}]`,
      "[^nope]",
      `^[${r.word()}`,
      "[^1]x",
      "^",
      `^[${r.word()} [x] ]`,
    ]),
  html: (r) =>
    r.pick([
      "<u>x</u>",
      `<span>${r.in()}</span>`,
      "<br>",
      "<b",
      "<!-- ] -->",
      `<sub>${r.word()}</sub>`,
      "a < b",
      '<a href="]">x</a>',
      "<br/>",
      "&amp;",
      "&lt;",
      '<i title=";">',
      "</u>",
      "<@K>",
      "<div>",
      "&#59;",
    ]),
  escape: (r) =>
    r.pick([
      "\\]",
      "\\[",
      "\\;",
      "\\@K",
      "\\*",
      "\\\\",
      "\\",
      "\\ ",
      "\\-",
      "\\{",
      "\\^",
      "\\`",
    ]),
  bracket: (r) =>
    r.pick([
      `[${r.in()}]`,
      "[",
      "]",
      `[[${r.word()}]`,
      "(a)",
      "{a}",
      "{",
      "}",
      "[]",
      `[${r.word()}; ${r.word()}]`,
      "[a] [b]",
    ]),
  semicolon: (r) =>
    r.pick([
      ";",
      "; ",
      ";;",
      `; ${r.word()}`,
      ` ;${r.word()}`,
      "*a; b*",
      "[a; b]",
      "; ;",
    ]),
  locator: (r) => r.pick(LOC),
  quote: (r) =>
    r.pick([
      '"a"',
      '"a; b"',
      "'a'",
      '"',
      "'",
      `"${r.in()}"`,
      `'${r.in()}'`,
      "it's",
      "“a]”",
      "--",
      "---",
      "...",
      "‘a",
      "’s",
    ]),
  script: (r) =>
    r.pick([
      "^2^",
      "~2~",
      "x^a b^",
      "H~2~O",
      "^a;b^",
      "~~a~~",
      "^",
      "~",
      "^[a]",
      "x^a\\ b^",
      "^@K^",
    ]),
  tex: (r) =>
    r.pick([
      "\\cite{x}",
      "\\emph{a; b}",
      "\\foo",
      "\\foo[a]{b}",
      "\\LaTeX{}",
      "\\textbf{]}",
      "\\ref{a}",
      "\\begin{x}a\\end{x}",
      "\\foo ",
      "\\%",
      "\\cite[p. 3]{K}",
    ]),
  wikilink: (r) =>
    r.pick([
      "[[Note]]",
      "[[Note|a; b]]",
      "![[img.png]]",
      "[[Note#h]]",
      "[[a]",
      "[[Note|x]] ",
      "[[a;b]]",
      "[[ab|@K]]",
      "![[a#^b]]",
    ]),
  highlight: (r) =>
    r.pick([
      `==${r.in()}==`,
      "==a; b==",
      "==",
      "== a ==",
      `==${r.word()}`,
      "==*a*==",
      "==🔴a==",
    ]),
  tag: (r) =>
    r.pick(["#tag", "#a/b", "#1", "^block", "#", "[!note]", "- [ ] ", "#tag;"]),
  comment: (r) => r.pick(["%%x%%", "%%[@h]%%", "%%", "%%a;b%%", "50%", "%"]),
};
export const CLASSES = [
  ...Object.keys(F),
  "break",
  "list",
  "table",
  "blockquote",
  "keyform",
  "adjacent",
  "mixed",
  "span",
];

function maker(seed, cls) {
  const next = random(seed);
  const r = {
    next,
    depth: 0,
    pick: (xs) => xs[Math.floor(next() * xs.length)],
    of: (xs, f) => f(r.pick(xs)),
    word: () => r.pick(WORDS),
    chance: (p) => next() < p,
    fragment: () =>
      cls in F
        ? F[cls](r)
        : cls === "mixed"
          ? F[r.pick(Object.keys(F))](r)
          : cls === "break"
            ? r.pick([
                "\n",
                " \n",
                "  \n",
                "\\\n",
                "\n  ",
                "\n- ",
                "\n> ",
                "\n1. ",
                "\n# ",
                "\n\n",
                "\n+ x",
              ])
            : r.word(),
    in: () => {
      if (r.depth > 2) return r.word();
      r.depth++;
      const x = r.pick([
        r.word,
        r.word,
        () => `${r.word()} ${r.fragment()}`,
        () => r.fragment(),
        () => r.cite(),
        () => `${r.word()} ${r.key()}`,
      ])();
      r.depth--;
      return x;
    },
    key: () =>
      cls === "keyform" || r.chance(0.1)
        ? r.pick([
            "@{a b}",
            "@{a.b.}",
            "@{x{y}z}",
            "-@{K}",
            "@K.",
            "@K:",
            "@K--x",
            "@K..x",
            "@*",
            "@_k",
            "@K_",
            "@{",
            "@",
            "@@K",
            "a@K",
            ".@K",
            "-@",
            "--@K",
            "@{http://x.org/a?b=c}",
            "@K,",
            "@K's",
            "@a:b:",
            "@k//x",
            "(@K)",
            "@K+x",
            "_@K_",
            "*@K*",
            "@K*x",
          ])
        : `${r.chance(0.2) ? "-" : ""}@${r.pick(KEYS)}`,
    affix: () => {
      const n = Math.floor(next() * 4);
      let s = "";
      for (let i = 0; i < n; i++)
        s +=
          (r.chance(0.55) ? r.fragment() : r.word()) +
          (r.chance(0.8) ? " " : "");
      return s;
    },
    tail: () =>
      (r.chance(0.35) ? r.pick([", ", " ", ",", "; "]) + r.pick(LOC) : "") +
      (r.chance(0.6) ? r.pick(["", " ", ", "]) + r.affix() : ""),
    segment: () => `${r.affix()}${r.key()}${r.tail()}`,
    cite: () => {
      const segments = () =>
        Array.from({ length: 1 + Math.floor(next() * 2.5) }, r.segment).join(
          r.pick(["; ", ";", " ; "]),
        );
      return r.pick([
        () => `[${segments()}]`,
        () => `[${segments()}]`,
        () => `[${segments()}]`,
        () => r.key(),
        () =>
          `${r.key()}${r.pick([" ", "", "  ", "\n"])}[${r.pick(LOC)}${r.chance(0.4) ? r.affix() : ""}]`,
        () => `${r.key()} [${r.affix()}; ${segments()}]`,
        () => `${r.key()} [${segments()}]`,
        () => `[${segments()}`,
        () =>
          `[${segments()}]${r.pick(["(u)", "[r]", "{.c}", "(", "[", "{", " (x)", "[@z]", "^[n]", ":"])}`,
      ])();
    },
    line: () => {
      const n = 1 + Math.floor(next() * 3);
      const out = [];
      for (let i = 0; i < n; i++) {
        out.push(r.chance(0.4) ? r.fragment() : r.word());
        out.push(r.cite());
      }
      if (r.chance(0.5)) out.push(r.chance(0.5) ? r.fragment() : r.word());
      return out.join(
        cls === "adjacent"
          ? r.pick(["", "", ".", ",", "(", "a"])
          : r.pick([" ", " ", ""]),
      );
    },
  };
  return r;
}

function block(r, cls) {
  const line = r.line;
  switch (
    cls === "mixed" ? r.pick(["", "", "list", "table", "blockquote"]) : cls
  ) {
    case "span": {
      const depth = r.pick([2, 3, 4, 5, 6]);
      const open = r.pick(["<span>", '<span class="mark">', '<span id="s">']);
      const closed = r.pick([0, 1, depth - 1, depth]);
      const inner = r.pick([r.key(), r.cite(), r.word()]);
      const nested = open.repeat(depth) + inner + "</span>".repeat(closed);
      return r.pick([
        `see ${nested} and ${r.key()}`,
        `[${nested} ${r.key()}, p. 3]`,
        `[${r.key()}, ${nested}]`,
        `${r.pick(["[", "*", "<div>"])}${nested} ${r.key()}`,
      ]);
    }
    case "list":
      return r.pick([
        () => `- ${line()}\n- ${line()}`,
        () => `- ${line()}\n  ${line()}`,
        () => `1. ${line()}\n2. ${line()}`,
        () => `- a\n\n  ${line()}\n- b`,
        () => `- a\n    - ${line()}\n    - ${line()}`,
        () => `text ${r.key()}\n- ${line()}`,
        () => `- [ ] ${line()}`,
        () => `- ${line()}\n\n    code [@c]\n\n        x [@c]`,
        () => `term\n:   ${line()}`,
        () => `- ${line()}\n${line()}`,
        () => `(@) ${line()}\n(@ex) b\n\nsee (@ex) and ${line()}`,
        () => `* [${r.word()} ${r.key()}\n* ${r.word()}]`,
        () => `| ${line()}\n| ${line()}`,
      ])();
    case "table":
      return r.pick([
        () => `| a | b |\n|---|---|\n| ${line()} | ${line()} |`,
        () => `| ${line()} | b |\n|:--|--:|\n| x | ${line()} |`,
        () => `a | b\n--|--\n${line()} | ${line()}`,
        () => `| a | b |\n|---|---|\n| [see @K \\| x] | y |`,
        () => `| a | b |\n|---|---|\n| [see @K | x] | y |`,
        () => `Table: ${line()}\n\n| a | b |\n|---|---|\n| 1 | ${r.cite()} |`,
        () =>
          `+---------------------------+-----+\n| [see @K, p. 3]            | b   |\n+===========================+=====+\n| @doe2020 [p. 3; also @k1] | x   |\n+---------------------------+-----+`,
        () =>
          `  a      b\n----- ----------------\n[@K]  @doe2020 [p. 3]\n\n${line()}`,
      ])();
    case "blockquote":
      return r.pick([
        () => `> ${line()}`,
        () => `> ${line()}\n> ${line()}`,
        () => `> [!note] ${line()}\n> ${line()}`,
        () => `> ${line()}\n${line()}`,
        () => `${line()}\n> ${line()}`,
        () => `> > ${line()}\n> ${line()}`,
        () => `> - ${line()}\n>   ${line()}`,
        () => `> [see @K\n> and more, p. 3]`,
        () => `> @K\n> [p. 3]`,
        () => `> \`\`\`\n> [@c]\n> \`\`\`\n> ${line()}`,
      ])();
    default:
      return r.pick([
        line,
        line,
        line,
        () => `# ${line()}`,
        () => `${line()}\n${line()}`,
        () => `${line()}\n\n${line()}`,
        () => `${line()}\n===`,
      ])();
  }
}

export function generated({ seed = 20261230, perClass = 300 } = {}) {
  const out = [];
  CLASSES.forEach((cls, c) => {
    for (let i = 0; i < perClass; i++) {
      const r = maker(seed + c * 100003 + i * 7, cls);
      let text = block(r, cls);
      if (text.includes("[^1]") && r.chance(0.6))
        text += `\n\n[^1]: the note ${r.chance(0.5) ? r.cite() : ""}`;
      if (text.includes("[r]") && r.chance(0.6))
        text += "\n\n[r]: http://x.org";
      out.push({ cls: `gen:${cls}`, name: `${cls}#${i}`, note: text });
    }
  });
  return out;
}
