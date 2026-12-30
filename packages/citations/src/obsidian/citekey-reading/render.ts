import type { HeldCitation } from "#obsidian/citation-text/present.ts";

import { dynamicRegExp } from "@zotlit/config/regex";
import { scanPandocCitations } from "@zotlit/templates/pandoc-citation";

const EXCLUDED_SELECTOR =
  "code, pre, a, .math, mjx-container, .frontmatter, .metadata-container";

const EMPHASIS_SELECTOR = "em, strong, del";

const MARKUP_SELECTOR = `${EMPHASIS_SELECTOR}, mark, code, .math, a.external-link, a.internal-link`;

const MARKUP = "\uFFFC";
const BOUNDARY = "\n";

interface TextPoint {
  node: Text;
  offset: number;
}

export interface SectionCitation extends HeldCitation {
  from: TextPoint;
  to: TextPoint;
}

export function sectionCitations(root: HTMLElement): SectionCitation[] {
  if (root.closest(EXCLUDED_SELECTOR)) return [];
  return elementCitations(root).sort((a, b) => order(a.from, b.from));
}

function order(a: TextPoint, b: TextPoint): number {
  if (a.node === b.node) return a.offset - b.offset;
  const position = a.node.compareDocumentPosition(b.node);
  return (position & Node.DOCUMENT_POSITION_FOLLOWING) === 0 ? 1 : -1;
}

interface Piece {
  child: Node;
  start: number;
  end: number;
}

function elementCitations(element: Element): SectionCitation[] {
  const found: SectionCitation[] = [];
  const pieces: Piece[] = [];
  let text = "";
  for (const child of element.childNodes) {
    const start = text.length;
    if (child.nodeType === Node.TEXT_NODE) text += (child as Text).data;
    else if (child.nodeType === Node.ELEMENT_NODE) {
      const inner = child as Element;
      const own = inner.matches(EXCLUDED_SELECTOR)
        ? []
        : elementCitations(inner);
      found.push(...own);
      text +=
        own.length === 0 && inner.matches(MARKUP_SELECTOR) ? MARKUP : BOUNDARY;
    }
    pieces.push({ child, start, end: text.length });
  }
  for (const { start, end, items } of scanPandocCitations(text)) {
    const within = pieces.filter(
      (piece) => piece.end > start && piece.start < end,
    );
    const first = within[0]!;
    const last = within.at(-1)!;
    found.push({
      from: { node: first.child as Text, offset: start - first.start },
      to: { node: last.child as Text, offset: end - last.start },
      source: text.slice(start, end),
      markdownPattern:
        within.length === 1
          ? undefined
          : dynamicRegExp(
              "the Markdown that can stand behind the rendered nodes",
              `^${within
                .map(({ child, start: at }) =>
                  child.nodeType === Node.TEXT_NODE
                    ? RegExp.escape(
                        (child as Text).data.slice(
                          Math.max(0, start - at),
                          end - at,
                        ),
                      )
                    : markdownOf(child),
                )
                .join("")}$`,
              "u",
            ),
      keys: items.map((item) => ({
        citekey: item.citationKey,
        start: item.start - start,
        end: item.end - start,
      })),
    });
  }
  return found;
}

function markdownOf(node: Node): string {
  if (node.nodeType !== Node.ELEMENT_NODE)
    return RegExp.escape(node.textContent ?? "");
  const element = node as Element;
  if (element.matches(".math")) return String.raw`\$+[^$]+\$+`;
  const text = [...element.childNodes].map(markdownOf).join("");
  if (element.matches("code")) return `\`+ ?${text} ?\`+`;
  if (element.matches("mark"))
    return String.raw`==\p{Extended_Pictographic}?${text}==`;
  if (element.matches("a.internal-link")) {
    const linktext = RegExp.escape(element.getAttribute("data-href") ?? "");
    const alias = element.hasAttribute("aria-label")
      ? String.raw`\\?\|\s*${text}\s*`
      : "";
    return String.raw`(?:\[\[\s*${linktext}\s*${alias}\]\]|\[${text}\]\(.*?\))`;
  }
  if (element.matches("a"))
    return String.raw`(?:\[${text}\]\(.*?\)|<?${text}>?)`;
  return element.matches(EMPHASIS_SELECTOR) ? `[*_~]+${text}[*_~]+` : text;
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
