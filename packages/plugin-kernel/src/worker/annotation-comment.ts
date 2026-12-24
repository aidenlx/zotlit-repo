import { regex } from "@zotlit/config/regex";

export const COMMENT_FORMATS = ["b", "i", "sub", "sup"] as const;
export type CommentFormat = (typeof COMMENT_FORMATS)[number];

export interface FormatSpan {
  format: CommentFormat;
  from: number;
  contentFrom: number;
  contentTo: number;
  to: number;
}

export function parseComment(text: string): FormatSpan[] {
  const lower = text.replaceAll(/[A-Z]/g, (letter) => letter.toLowerCase());
  const spans: FormatSpan[] = [];
  const walk = (from: number, to: number): void => {
    let pos = from;
    while (pos < to) {
      const span = nextSpan(lower, pos, to);
      if (!span) return;
      spans.push(span);
      walk(span.contentFrom, span.contentTo);
      pos = span.to;
    }
  };
  walk(0, text.length);
  return spans;
}

function nextSpan(lower: string, from: number, to: number): FormatSpan | null {
  const opens = COMMENT_FORMATS.map((format) => ({
    format,
    at: lower.indexOf(`<${format}>`, from),
  }))
    .filter(({ format, at }) => at >= 0 && at + format.length + 2 <= to)
    .sort((a, b) => a.at - b.at);
  for (const { format, at } of opens) {
    const contentFrom = at + format.length + 2;
    const close = lower.indexOf(`</${format}>`, contentFrom);
    const end = close + format.length + 3;
    if (close < 0 || end > to) continue;
    return { format, from: at, contentFrom, contentTo: close, to: end };
  }
  return null;
}

const MARKERS: Record<CommentFormat, readonly [open: string, close: string]> = {
  b: ["**", "**"],
  i: ["_", "_"],
  sub: ["<sub>", "</sub>"],
  sup: ["<sup>", "</sup>"],
};

const ESCAPED = "\\\\[^]";
const CODE = "(`+)(?!`)(?:(?!\\n\\s*\\n)[^])*?[^`]\\1(?!`)";
const UNOPENED_CODE = "`+";
const DISPLAY_MATH = "\\$\\$[^]+?\\$\\$";
const INLINE_MATH =
  "\\$(?!\\s)(?:(?!\\n\\s*\\n)(?:\\\\[^]|[^$\\\\]))*?(?:\\\\\\S|[^$\\\\\\s])\\$(?!\\d)";
const AUTOLINK = "<[a-z][a-z\\d+.-]+:[^\\s<>]*>";
const TAG_START = "<(?=[a-z/!?])";

/**
 * Markdown can read `TAG_START` as a tag and hide it, so the comment needs
 * `&lt;` there. Obsidian shows `&lt;` literally in code, in math and after a
 * backslash, and it breaks an autolink, so those tokens come first.
 */
const TOKENS = regex.as(
  `${ESCAPED}|${CODE}|${UNOPENED_CODE}|${DISPLAY_MATH}|${INLINE_MATH}|${AUTOLINK}|${TAG_START}`,
  "gi",
);

export function commentToMarkdown(comment: string): string {
  const text = comment.replaceAll(/[ \t\r]+/g, " ");
  const units = text.split("");
  for (const match of text.matchAll(TOKENS)) {
    if (match[0] === "<") units[match.index] = "&lt;";
  }

  const spans = parseComment(text);
  let next = 0;
  const render = (from: number, to: number): string => {
    let markdown = "";
    let pos = from;
    while (next < spans.length && spans[next]!.from < to) {
      const span = spans[next++]!;
      markdown += units.slice(pos, span.from).join("");
      markdown += wrap(
        render(span.contentFrom, span.contentTo),
        MARKERS[span.format],
      );
      pos = span.to;
    }
    return markdown + units.slice(pos, to).join("");
  };
  return render(0, text.length)
    .replaceAll(/ *\n */g, "  \n")
    .trim();
}

/** Markdown reads no marker that has white space on its inner side. */
function wrap(content: string, [open, close]: readonly [string, string]) {
  const inner = content.trim();
  if (!inner) return content;
  const start = content.indexOf(inner);
  const end = start + inner.length;
  return `${content.slice(0, start)}${open}${inner}${close}${content.slice(end)}`;
}
