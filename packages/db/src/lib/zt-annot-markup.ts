// The format of the text and the comment of a Zotero annotation: its parts, its Markdown, and its plain text.
import { regex } from "arkregex";

/**
 * Zotero stores the text and the comment of an annotation as plain text in
 * which only these pairs are markup.
 *
 * @see https://github.com/zotero/zotero/blob/9.0.3/reader/src/common/components/common/editor.js#L4
 */
export const MARKUP_FORMATS = ["b", "i", "sub", "sup"] as const;
export type MarkupFormat = (typeof MARKUP_FORMATS)[number];

export const MARKUP_TAG_SOURCE = `</?(?:${MARKUP_FORMATS.join("|")})>`;

/** One matched tag pair, in offsets of the stored text. */
export interface MarkupSpan {
  format: MarkupFormat;
  /** Start of the opening tag. */
  from: number;
  contentFrom: number;
  contentTo: number;
  /** End of the closing tag. */
  to: number;
}

export type MarkupNode =
  | string
  | { readonly format: MarkupFormat; readonly children: readonly MarkupNode[] };

/**
 * Every tag pair Zotero renders, outer before inner.
 *
 * Mirrors Zotero's `walkFormat`: in each run of text, the earliest opening tag
 * that has a closing tag after it wins, its content is parsed again on its own,
 * and the text after it is parsed next. An opening tag with no match stays
 * literal text, and so does a pair that crosses another.
 *
 * @see https://github.com/zotero/zotero/blob/9.0.3/reader/src/common/components/common/editor.js#L66
 */
export function parseMarkup(text: string): MarkupSpan[] {
  const lower = text.replaceAll(/[A-Z]/g, (letter) => letter.toLowerCase());
  const spans: MarkupSpan[] = [];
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

function nextSpan(lower: string, from: number, to: number): MarkupSpan | null {
  const opens = MARKUP_FORMATS.map((format) => ({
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

export function markupNodes(text: string): MarkupNode[] {
  const spans = parseMarkup(text);
  let next = 0;
  const read = (from: number, to: number): MarkupNode[] => {
    const nodes: MarkupNode[] = [];
    let pos = from;
    while (next < spans.length && spans[next]!.from < to) {
      const span = spans[next++]!;
      if (pos < span.from) nodes.push(text.slice(pos, span.from));
      const children = read(span.contentFrom, span.contentTo);
      if (children.length > 0) nodes.push({ format: span.format, children });
      pos = span.to;
    }
    if (pos < to) nodes.push(text.slice(pos, to));
    return nodes;
  };
  return read(0, text.length);
}

export function markupToPlainText(text: string): string {
  const plain = (nodes: readonly MarkupNode[]): string =>
    nodes
      .map((node) => (typeof node === "string" ? node : plain(node.children)))
      .join("");
  return plain(markupNodes(text));
}

const ESCAPED = "\\\\[^]";
const CODE = "(`+)(?!`)(?:(?!\\n\\s*\\n)[^])*?[^`]\\1(?!`)";
const UNOPENED_CODE = "`+";
const DISPLAY_MATH = "\\$\\$[^]+?\\$\\$";
const INLINE_MATH =
  "\\$(?!\\s)(?:(?!\\n\\s*\\n)(?:\\\\[^]|[^$\\\\]))*?(?:\\\\\\S|[^$\\\\\\s])\\$(?!\\d)";
const AUTOLINK = "<[a-z][a-z\\d+.-]+:[^\\s<>]*>";
const BARE_URL = "\\b(?:https?://|www\\.)[^\\s<]+";
const TAG_START = "<(?=[a-z/!?])";

/**
 * Markdown can read `TAG_START` as a tag and hide it, so the text needs
 * `&lt;` there. Obsidian shows `&lt;` literally in code, in math and after a
 * backslash, and it breaks an autolink, so those tokens come first.
 */
const TOKENS = regex.as(
  `${ESCAPED}|${CODE}|${UNOPENED_CODE}|${DISPLAY_MATH}|${INLINE_MATH}|${AUTOLINK}|${TAG_START}`,
  "gi",
);
const TOKENS_WITHOUT_MATH = regex.as(
  `${ESCAPED}|${CODE}|${UNOPENED_CODE}|${AUTOLINK}|${BARE_URL}|${TAG_START}|\\$`,
  "gi",
);

/**
 * @param options.math Whether a `$` can start math. A highlight is text of the
 *   document, so its `$` is a character; a person can type math in a comment.
 */
export function markupToMarkdown(
  source: string,
  { math = true }: { math?: boolean } = {},
): string {
  const text = source.replaceAll(/[ \t\r]+/g, " ");
  const tags = new Set(
    parseMarkup(text).flatMap(({ from, contentTo }) => [from, contentTo]),
  );
  const units = text.split("");
  const tokens = math ? TOKENS : TOKENS_WITHOUT_MATH;
  for (const { 0: token, index } of text.matchAll(tokens)) {
    if (token === "<" && !tags.has(index)) units[index] = "&lt;";
    if (token === "$") units[index] = "\\$";
  }
  return renderMarkdown(markupNodes(units.join("")), "", "")
    .replaceAll(/ *\n */g, "  \n")
    .trim();
}

const MARKERS: Partial<Record<MarkupFormat, string>> = { b: "**", i: "_" };

function renderMarkdown(
  nodes: readonly MarkupNode[],
  charBefore: string,
  charAfter: string,
): string {
  let markdown = "";
  nodes.forEach((node, at) => {
    if (typeof node === "string") {
      markdown += node;
      return;
    }
    const marker = MARKERS[node.format];
    const content = renderMarkdown(node.children, marker?.[0] ?? ">", "<");
    const inner = content.trim();
    if (!inner) {
      markdown += content;
      return;
    }
    // Markdown reads no marker that has white space on its inner side.
    const [before = "", after = ""] = content.split(inner);
    markdown += before;
    const next = nodes[at + 1] ?? charAfter;
    const following = after || (typeof next === "string" ? next : "<");
    const reads =
      marker !== undefined &&
      readsMarker(marker, markdown.at(-1) ?? charBefore, inner[0]!) &&
      readsMarker(marker, following[0] ?? "", inner.at(-1)!);
    markdown += reads
      ? `${marker}${inner}${marker}`
      : `<${node.format}>${inner}</${node.format}>`;
    markdown += after;
  });
  return markdown;
}

const SPACE_OR_SYMBOL = /[\s\p{P}\p{S}]/u;
const WORD = /[\p{L}\p{M}\p{N}]/u;

/**
 * Half of a surrogate pair is in no class, so italic text beside an emoji gets
 * a tag: the renderers do not agree on `_` there.
 */
function readsMarker(marker: string, outside: string, inside: string): boolean {
  if (outside === marker[0]) return false;
  if (outside === "" || SPACE_OR_SYMBOL.test(outside)) return true;
  return marker === "**" && WORD.test(inside);
}
