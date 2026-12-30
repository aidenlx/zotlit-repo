import type { HeldCitation } from "#obsidian/citation-text/present.ts";
import type { NoteScanRecord } from "#worker/citation-index/scan-note.ts";
interface TextPoint {
  node: Text;
  offset: number;
}

export interface SectionCitation extends HeldCitation {
  start: number;
  from: TextPoint;
  to: TextPoint;
}

const excluded =
  "pre, mjx-container, .frontmatter, .metadata-container, .footnote-ref, img";
const blocks = "p, li, td, th, blockquote, div, h1, h2, h3, h4, h5, h6";

function normalize(text: string) {
  return text
    .replaceAll(/\s/g, "")
    .replaceAll(/[“”]/g, '"')
    .replaceAll(/[‘’]/g, "'")
    .replaceAll("–", "--")
    .replaceAll("—", "---")
    .replaceAll("…", "...");
}

interface SectionSource {
  markdown: string;
  from?: number | undefined;
  footnoteCitationIndices?: readonly number[] | undefined;
}

export function sectionCitations(
  root: HTMLElement,
  { markdown, from, footnoteCitationIndices }: SectionSource,
  groups: NoteScanRecord["citations"],
): SectionCitation[] {
  const ordered = footnoteCitationIndices
    ? footnoteCitationIndices.map((index) => groups[index]!)
    : groups.toSorted((a, b) => a.start - b.start);
  return placeCitations(
    root,
    ordered.map((group) => ({
      start: group.start,
      source: markdown.slice(group.start, group.end),
      display: group.display,
      keys: group.keys.map((key) => ({
        ...key,
        start: key.start - group.start,
        end: key.end - group.start,
      })),
    })),
    { markdown, from },
  );
}
export function placeCitations(
  root: HTMLElement,
  groups: readonly (HeldCitation & {
    start: number;
    display: string | null | undefined;
  })[],
  { markdown, from: start = 0 }: SectionSource,
): SectionCitation[] {
  if (root.closest(excluded) || groups.length === 0) return [];
  const points: TextPoint[] = [];
  let text = "";
  function visit(node: Node) {
    if (node.nodeType === Node.TEXT_NODE) {
      const part = node as Text;
      for (let offset = 0; offset < part.length; offset++) {
        const ch = part.data[offset]!;
        const chars = /[\s“”‘’–—…]/.test(ch) ? normalize(ch) : ch;
        text += chars;
        for (let i = 0; i < chars.length; i++)
          points.push({ node: part, offset });
      }
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;
    if (
      el.matches(`${excluded}, .math`) ||
      (el !== root && el.matches(".internal-embed"))
    ) {
      text += el.matches(".math") ? "\uFFFC" : "\0";
      points.length++;
      return;
    }
    const block = el.matches(blocks);
    if (block) {
      text += "\0";
      points.length++;
    }
    for (const child of el.childNodes) visit(child);
    if (block) {
      text += "\0";
      points.length++;
    }
  }
  visit(root);
  let at = 0;
  let sourceAt = start;
  const found: SectionCitation[] = [];
  for (const group of groups) {
    if (group.display == null) continue;
    const target = normalize(group.display);
    const before = markdown.slice(sourceAt, group.start);
    sourceAt = group.start + group.source.length;
    let escaped = before.split(`\\${group.source}`).length - 1;
    let index = text.indexOf(target, at);
    while (index >= 0) {
      if (!points[index]?.node.parentElement?.closest("a,code")) {
        if (escaped === 0) break;
        escaped--;
      }
      index = text.indexOf(target, index + 1);
    }
    if (index < 0) continue;
    const from = points[index];
    const last = points[index + target.length - 1];
    if (!from || !last) continue;
    at = index + target.length;
    found.push({
      start: group.start,
      source: group.source,
      from,
      to: { node: last.node, offset: last.offset + 1 },
      keys: group.keys,
    });
  }
  return found;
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
