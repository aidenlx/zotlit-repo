import type { HeldCitation } from "#obsidian/citation-text/present.ts";
import type { readingSource } from "#obsidian/citation-text/reading-source.ts";
import type { ElementCitation } from "#worker/citation-index/scan-note.ts";

import {
  autolinkText,
  normalize,
  VisibleMarkers,
} from "#worker/citation-index/display.ts";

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

function delimiters(el: Element): [string, string] {
  switch (el.tagName) {
    case "EM":
      return ["*", "*"];
    case "STRONG":
      return ["**", "**"];
    case "DEL":
      return ["~~", "~~"];
    case "BR":
      return [" ", ""];
    default:
      return el.matches(blocks) ? ["\n\n", "\n\n"] : ["", ""];
  }
}

type Placement = Pick<ElementCitation, "start" | "source" | "keys"> & {
  display?: string | null;
  marker?: number;
  inFootnote?: boolean;
};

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
    part.nodeValue !== source.trimEnd() ||
    root.closest(excluded)
  )
    return;
  const node = part as Text;
  const found: SectionCitation[] = [];
  for (const group of record.within(from, to)) {
    if (group.display == null) continue;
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
  const points: TextPoint[] = [];
  const markers = new VisibleMarkers();
  let text = "";
  const rebuilt = source === undefined;
  function append(s: string) {
    text += s;
    points.length = text.length;
  }
  function visit(node: Node, footnote: boolean) {
    if (node.nodeType === Node.TEXT_NODE) {
      const part = node as Text;
      const literal = rebuilt ? escapes?.(part.data) : undefined;
      const value = rebuilt ? part.data : autolinkText(part.data);
      const start = text.length;
      for (let offset = 0; offset < value.length; offset++) {
        const ch = value[offset]!;
        if (literal?.has(offset)) append("\\");
        const chars = !rebuilt && /[\s“”‘’–—…]/.test(ch) ? normalize(ch) : ch;
        text += chars;
        for (let i = 0; i < chars.length; i++)
          points.push({ node: part, offset });
      }
      if (!rebuilt) markers.append(text.slice(start), footnote, start);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;
    if (
      el.matches(excluded) ||
      (el !== root && el.matches(".internal-embed"))
    ) {
      append(rebuilt ? "\n\n" : "\0");
      return;
    }
    if (el.matches(".math")) {
      append(rebuilt ? "$x$" : "\uFFFC");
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
    const [open, close] = rebuilt
      ? delimiters(el)
      : el.matches(blocks)
        ? ["\0", "\0"]
        : ["", ""];
    append(open);
    const note = footnote || el.matches(".footnotes");

    for (const child of el.childNodes) visit(child, note);
    append(close);
  }
  if (!root.closest(excluded)) visit(root, false);
  return {
    markdown: source ?? text,
    place(groups: readonly Placement[]): SectionCitation[] {
      const found: SectionCitation[] = [];
      for (const group of groups) {
        if (group.display == null) continue;
        let start = group.start;
        let end = start + group.source.length;
        if (!rebuilt) {
          const anchor = markers.positions(!!group.inFootnote)[
            group.marker ?? -1
          ];
          if (anchor === undefined) continue;
          const target = normalize(group.display);
          const prefix = target.indexOf("@");
          if (prefix < 0) continue;
          start = anchor - prefix;
          end = start + target.length;
          if (text.slice(start, end) !== target) continue;
        }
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
