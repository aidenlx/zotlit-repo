import { dynamicRegExp } from "@zotlit/config/regex";
// Lines and the containers that hold them, as Obsidian's reader sees them.

const MARKERS = /^(?: *(?:>|(?:[-*+]|\d{1,9}[.)]) (?:\[.\] )?))* */;
const ITEM = /^ *(?:[-*+]|\d{1,9}[.)])(?: +|$)/;
/** What ends an item without a blank line before it. */
const ENDS_ITEM = /^ *(?:#{1,6} |`{3}|~{3}|%%|(?:[-*+]|\d{1,9}[.)])(?: |$))/;
/** What ends a quote: the same, and display math that stays open in its line. */
const ENDS_QUOTE = dynamicRegExp(
  "Match the container boundaries of quotes and lists",
  `${ENDS_ITEM.source}|^ *\\$\\$+[^$]*$`,
);

export const lineStart = (text: string, at: number) =>
  at <= 0 ? 0 : text.lastIndexOf("\n", at - 1) + 1;
export function lineEnd(text: string, at: number): number {
  const end = text.indexOf("\n", at);
  return end < 0 ? text.length : end;
}
/** True when only the markers of quotes, items and tasks stand before `at` in its line. */
export function opensLine(text: string, at: number): boolean {
  const from = lineStart(text, at);
  return MARKERS.exec(text.slice(from, at))![0].length === at - from;
}
/** The line without its quote markers. */
const unquoted = (raw: string, count: number) => {
  let line = raw;
  let quotes = count;
  for (; quotes > 0; quotes--) line = line.replace(/^ *> ?/, "");
  return line;
};
const quotesOf = (line: string) =>
  /^(?: *>)*/.exec(line)![0].replaceAll(" ", "").length;
const indentOf = (line: string) => line.length - line.trimStart().length;

/** The column of the item that holds the line at `from`, or 0. */
function itemColumn(text: string, from: number, quotes: number): number {
  const own = unquoted(text.slice(from, lineEnd(text, from)), quotes);
  let indent = indentOf(own);
  for (let start = from; ; start = lineStart(text, start - 1)) {
    const line = unquoted(text.slice(start, lineEnd(text, start)), quotes);
    const item = ITEM.exec(line);
    if (item && (start === from || item[0].length <= indent + 1))
      return item[0].length;
    if (line.trim() !== "" && start !== from) {
      if (indentOf(line) === 0) return 0;
      indent = Math.min(indent, indentOf(line));
    }
    if (start === 0) return 0;
  }
}

/** The end of the innermost quote or item that holds `at`, or null outside of both. */
export function containerEnd(text: string, at: number): number | null {
  const from = lineStart(text, at);
  const quotes = quotesOf(text.slice(from, at));
  const column = itemColumn(text, from, quotes);
  if (quotes === 0 && column === 0) return null;
  let blank = false;
  for (
    let start = lineEnd(text, at) + 1;
    start < text.length;
    start = lineEnd(text, start) + 1
  ) {
    const raw = text.slice(start, lineEnd(text, start));
    const outside = quotesOf(raw) < quotes;
    const line = unquoted(raw, quotes);
    if (outside && (raw.trim() === "" || ENDS_QUOTE.test(raw)))
      return start - 1;
    if (
      !outside &&
      column > 0 &&
      line.trim() !== "" &&
      indentOf(line) < column &&
      (blank || ENDS_ITEM.test(line))
    )
      return start - 1;
    blank = line.trim() === "";
  }
  return text.length;
}
