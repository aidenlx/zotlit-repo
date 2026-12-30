import { dynamicRegExp } from "@zotlit/config/regex";

// The Obsidian syntax that ZotLit supports. A rule for more syntax goes into `RULES`; the port stays as it is.
import type { Rule, Token } from "./hide.ts";
import { containerEnd, lineEnd, opensLine } from "./lines.ts";

const shown = (end: number): Token => ({ end, hidden: false });
const hidden = (end: number): Token => ({ end, hidden: true });

export const frontMatter: Rule = {
  name: "front-matter",
  opens: "-",
  read(text, at) {
    if (at !== 0 || !text.startsWith("---\n")) return null;
    const close = /\n---[ \t]*(?=\n)/.exec(text);
    return close && hidden(close.index + close[0].length);
  },
};

export const escape: Rule = {
  name: "escape",
  opens: "\\",
  read: (_, at) => shown(at + 2),
};

/** Code is not hidden: the port reads it. The rule only keeps the other rules out of it. */
export const code: Rule = {
  name: "code",
  opens: "`~",
  read(text, at) {
    const mark = text[at]!;
    let end = at;
    while (text[end] === mark) end++;
    const size = end - at;
    const first = lineEnd(text, end);
    if (
      size >= 3 &&
      opensLine(text, at) &&
      !(mark === "`" && text.slice(end, first).includes(mark))
    ) {
      const stop = containerEnd(text, at) ?? text.length;
      const close = dynamicRegExp(
        "Match the closing fence to its opener",
        `^[ >]*${mark}{${size},} *$`,
        "gm",
      );
      close.lastIndex = first + 1;
      const m = close.exec(text);
      return shown(m && m.index < stop ? m.index + m[0].length : stop);
    }
    if (mark === "~") return shown(end);
    const blank = text.slice(end).search(/\n[ >]*\n/);
    const paragraph = blank < 0 ? text.length : end + blank;
    const run = /`+/g;
    run.lastIndex = end;
    for (let m = run.exec(text); m && m.index < paragraph; m = run.exec(text))
      if (m[0].length === size) return shown(m.index + size);
    return shown(end);
  },
};

/** Display math that starts a line and does not close in it. It runs over blank lines, to a line that ends with `$$` or to the end of its quote or item. */
export const displayMath: Rule = {
  name: "math",
  opens: "$",
  read(text, at) {
    let end = at;
    while (text[end] === "$") end++;
    const size = end - at;
    if (size < 2) return null;
    const first = lineEnd(text, end);
    if (!opensLine(text, at) || text.slice(end, first).includes("$")) {
      const close = text.indexOf("$$", end);
      return shown(close >= 0 && close < first ? close + 2 : end);
    }
    const container = containerEnd(text, at);
    // In a quote or an item, Obsidian needs a line after the opener.
    if (container !== null && /^[ >\n]*$/.test(text.slice(first, container)))
      return shown(end);
    const stop = container ?? text.length;
    for (
      let start = first + 1;
      start < stop;
      start = lineEnd(text, start) + 1
    ) {
      const line = text.slice(start, lineEnd(text, start)).trimEnd();
      const run = /^[^$]*\${2,}$/.exec(line);
      if (run && line.endsWith("$".repeat(size)))
        return hidden(start + line.length);
    }
    return hidden(stop);
  },
};

/** `%%` to the next `%%` that is not in code, or to the end of the note. */
export const comment: Rule = {
  name: "comment",
  opens: "%",
  read(text, at) {
    if (text[at + 1] !== "%") return null;
    for (let end = at + 2; end < text.length;) {
      if (text.startsWith("%%", end)) return hidden(end + 2);
      const inner = text[end] === "`" ? code.read(text, end) : null;
      end = inner ? inner.end : end + 1;
    }
    return hidden(text.length);
  },
};

export const RULES: readonly Rule[] = [
  frontMatter,
  escape,
  code,
  displayMath,
  comment,
];
