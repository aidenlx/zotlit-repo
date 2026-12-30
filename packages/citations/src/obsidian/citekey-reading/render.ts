import type { HeldCitation } from "#obsidian/citation-text/present.ts";
import type { ElementCitation } from "#worker/citation-index/scan-note.ts";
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

function normalize(text: string) {
  return text
    .replaceAll(/\s/g, "")
    .replaceAll(/[“”]/g, '"')
    .replaceAll(/[‘’]/g, "'")
    .replaceAll("–", "--")
    .replaceAll("—", "---")
    .replaceAll("…", "...");
}

function delimiters(el: Element): [string, string] {
  switch (el.tagName) {
    case "EM":
      return ["*", "*"];
    case "STRONG":
      return ["**", "**"];
    case "DEL":
      return ["~~", "~~"];
    case "MARK":
      return ["==", "=="];
    case "CODE":
      return ["`", "`"];
    case "A":
      return ["[", `](${el.getAttribute("href") ?? ""})`];
    default:
      return el.matches(blocks) ? ["\n\n", "\n\n"] : ["", ""];
  }
}

type Placement = Pick<ElementCitation, "start" | "source" | "keys"> & {
  display?: string | null;
  marker?: number;
  inFootnote?: boolean;
};

export function renderedSection(root: HTMLElement, source?: string) {
  const points: TextPoint[] = [];
  const body: number[] = [];
  const notes: number[] = [];
  let text = "";
  const rebuilt = source === undefined;
  function append(s: string) {
    text += s;
    points.length = text.length;
  }
  function visit(node: Node, footnote: boolean, protectedText: boolean) {
    if (node.nodeType === Node.TEXT_NODE) {
      const part = node as Text;
      for (let offset = 0; offset < part.length; offset++) {
        const ch = part.data[offset]!;
        if (ch === "@" && !protectedText)
          (footnote ? notes : body).push(text.length);
        const chars = !rebuilt && /[\s“”‘’–—…]/.test(ch) ? normalize(ch) : ch;
        text += chars;
        for (let i = 0; i < chars.length; i++)
          points.push({ node: part, offset });
      }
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
    const [open, close] = rebuilt
      ? delimiters(el)
      : el.matches(blocks)
        ? ["\0", "\0"]
        : ["", ""];
    append(open);
    const note = footnote || el.matches(".footnotes");
    const autoLink =
      el.matches("a.external-link") &&
      (el.getAttribute("href") === el.textContent ||
        el.getAttribute("href") === `mailto:${el.textContent}`);
    const protect = protectedText || (!autoLink && el.matches("a,code"));
    for (const child of el.childNodes) visit(child, note, protect);
    append(close);
  }
  if (!root.closest(excluded)) visit(root, false, false);
  return {
    markdown: source ?? text,
    place(groups: readonly Placement[]): SectionCitation[] {
      const found: SectionCitation[] = [];
      for (const group of groups) {
        if (group.display == null) continue;
        let start = group.start;
        let end = start + group.source.length;
        if (!rebuilt) {
          const anchor = (group.inFootnote ? notes : body)[group.marker ?? -1];
          if (anchor === undefined) continue;
          const target = normalize(group.display);
          const key = group.keys[0]!;
          const prefix = target.indexOf(
            group.source[
              key.start + (group.source[key.start] === "-" ? 2 : 1)
            ] === "{"
              ? `@{${key.citekey}}`
              : `@${key.citekey}`,
          );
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
