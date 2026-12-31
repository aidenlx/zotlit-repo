import type { HeldCitation } from "#obsidian/citation-text/present.ts";
import type { readingSource } from "#obsidian/citation-text/reading-source.ts";
import type {
  ElementCitation,
  ElementInput,
} from "#worker/citation-index/scan-note.ts";

import { normalize } from "#worker/citation-index/display.ts";

interface TextPoint {
  node: Text;
  offset: number;
}

export interface SectionCitation extends HeldCitation {
  start: number;
  display: string;
  footnote: boolean;
  from: TextPoint;
  to: TextPoint;
}

const excluded =
  "pre, mjx-container, .frontmatter, .metadata-container, .footnote-ref, .footnote-backref, img";
const blocks = "p, li, td, th, blockquote, div, h1, h2, h3, h4, h5, h6";

const marks: Readonly<Record<string, string>> = {
  EM: "*",
  STRONG: "**",
  DEL: "~~",
  MARK: "==",
};
const inlineHtml =
  "abbr, b, bdi, bdo, big, cite, data, dfn, font, i, ins, kbd, q, s, samp, small, span, strike, sub, sup, time, tt, u, var";

function inUrl(text: string) {
  const space = Math.max(text.lastIndexOf(" "), text.lastIndexOf("\n"));
  return /:\/\/|\bdoi:/i.test(text.slice(space + 1));
}

function delimiters(el: Element, before: string): [string, string] {
  const mark = marks[el.tagName];
  if (mark) {
    // Pandoc ends a URL before a last asterisk, but keeps a last underscore in it.
    const written = inUrl(before) ? mark.replaceAll("*", "_") : mark;
    return [written, written];
  }
  if (el.tagName === "BR") {
    // Obsidian writes a newline after the `<br>` of a line break, and none after the tag of a note.
    const lineBreak = el.nextSibling?.nodeValue?.startsWith("\n");
    return [lineBreak ? " " : "<br>", ""];
  }
  if (el.matches(blocks)) return ["\n\n", "\n\n"];
  const tag = el.localName;
  return el.matches(inlineHtml) ? [`<${tag}>`, `</${tag}>`] : ["", ""];
}

export function plainSection(
  root: HTMLElement,
  { from, to }: { from: number; to: number },
  record: ReturnType<typeof readingSource>,
) {
  const source = record.text.slice(from, to);
  const part = root.firstChild?.firstChild;
  if (
    part?.nodeType !== Node.TEXT_NODE ||
    part.nextSibling ||
    root.childNodes.length !== 1 ||
    part.parentElement?.tagName !== "P" ||
    part.nodeValue?.trimEnd() !== source.trimEnd() ||
    root.closest(excluded)
  )
    return;
  const node = part as Text;
  const found: SectionCitation[] = [];
  let covered = from;
  for (const group of record.within(from, to)) {
    if (group.display == null || group.start < covered) continue;
    covered = group.end;
    const start = group.start - from;
    found.push({
      start,
      display: group.display,
      source: source.slice(start, group.end - from),
      footnote: false,
      keys: group.keys.map((key) => ({
        ...key,
        start: key.start - group.start,
        end: key.end - group.start,
      })),
      from: { node, offset: start },
      to: { node, offset: group.end - from },
    });
  }
  return found;
}

export function renderedSection(
  root: HTMLElement,
  source?: string,
  escapes?: ReturnType<typeof readingSource>["escapes"],
) {
  const body: TextPoint[] = [],
    notes: TextPoint[] = [];
  let text = "",
    noteText = "";
  const rebuilt = source === undefined;
  function append(s: string) {
    text += s;
    body.length = text.length;
  }
  function visit(node: Node, footnote: boolean) {
    if (node.nodeType === Node.TEXT_NODE) {
      const part = node as Text;
      const literal = rebuilt ? escapes?.(part.data) : undefined;
      const points = footnote && !rebuilt ? notes : body;
      let value = "";
      for (let offset = 0; offset < part.length; offset++) {
        if (literal?.has(offset)) {
          value += "\\";
          points.length++;
        }
        const ch = part.data[offset]!;
        const chars = !rebuilt && /[\s“”‘’–—…]/.test(ch) ? normalize(ch) : ch;
        value += chars;
        for (let i = 0; i < chars.length; i++)
          points.push({ node: part, offset });
      }
      if (points === notes) noteText += value;
      else text += value;
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;
    if (
      el.matches(excluded) ||
      el.hasAttribute("data-preview-embed") ||
      (el !== root && el.matches(".internal-embed"))
    ) {
      if (rebuilt)
        append(
          el.matches("img,.internal-embed,[data-preview-embed]") ? " " : "\n\n",
        );
      return;
    }
    const note = footnote || el.matches(".footnotes");
    if (el.matches(".math")) {
      if (rebuilt) append("$x$");
      else if (note) {
        noteText += "\uFFFC";
        notes.length++;
      } else append("\uFFFC");
      return;
    }
    if (rebuilt && el.matches("a,code")) {
      const value = el.textContent ?? "";
      const fence = "`".repeat(
        1 +
          Math.max(0, ...Array.from(value.matchAll(/`+/g), (m) => m[0].length)),
      );
      append(`${fence} ${value} ${fence}`);
      return;
    }
    const [open, close] = rebuilt ? delimiters(el, text) : ["", ""];
    if (open) append(open);
    for (const child of el.childNodes) visit(child, note);
    if (close) append(close);
  }
  if (!root.closest(excluded)) visit(root, false);
  const input: ElementInput = rebuilt
    ? { markdown: text }
    : { markdown: source, visible: { body: text, notes: noteText } };
  return {
    input,
    place(groups: readonly ElementCitation[]): SectionCitation[] {
      const found: SectionCitation[] = [];
      for (const group of groups) {
        const { from: start, to: end } = group;
        const points = group.note && !rebuilt ? notes : body;
        const from = points[start],
          last = points[end - 1];
        if (!from || !last || from.node.parentElement?.closest("a,code"))
          continue;
        found.push({
          source: group.source,
          display: group.display,
          keys: group.keys,
          start: group.start,
          footnote: from.node.parentElement?.closest(".footnotes") != null,
          from,
          to: { node: last.node, offset: last.offset + 1 },
        });
      }
      return found.sort((a, b) =>
        a.from.node === b.from.node
          ? a.from.offset - b.from.offset
          : (a.from.node.compareDocumentPosition(b.from.node) &
                Node.DOCUMENT_POSITION_FOLLOWING) !==
              0
            ? -1
            : 1,
      );
    },
  };
}

export type FormatCitation = (
  citation: SectionCitation,
  index: number,
  renderedNodes: readonly ChildNode[],
) => Node | null;

export function replaceCitations(
  citations: readonly SectionCitation[],
  format: FormatCitation,
): void {
  for (let index = citations.length - 1; index >= 0; index -= 1) {
    const citation = citations[index]!;
    if (citation.from.node.parentNode !== citation.to.node.parentNode) {
      const range = citation.from.node.ownerDocument.createRange();
      range.setStart(citation.from.node, citation.from.offset);
      range.setEnd(citation.to.node, citation.to.offset);
      const nodes = [...range.cloneContents().childNodes];
      const formatted = format(citation, index, nodes);
      if (formatted) {
        range.deleteContents();
        range.insertNode(formatted);
      }
      continue;
    }
    const renderedNodes = splitOutRenderedNodes(citation);
    const parent = renderedNodes[0]!.parentNode!;
    const after = renderedNodes.at(-1)!.nextSibling;
    const formatted = format(citation, index, renderedNodes);
    if (!formatted) continue;
    for (const node of renderedNodes)
      if (node.parentNode === parent) node.remove();
    parent.insertBefore(formatted, after);
  }
}

function splitOutRenderedNodes({ from, to }: SectionCitation): ChildNode[] {
  to.node.splitText(to.offset);
  const first = from.node.splitText(from.offset);
  const last = to.node === from.node ? first : to.node;
  const nodes: ChildNode[] = [first];
  while (nodes.at(-1) !== last) nodes.push(nodes.at(-1)!.nextSibling!);
  return nodes;
}
