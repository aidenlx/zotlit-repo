import type {
  CitationKeyState,
  CitationSource,
  KeyStateOf,
} from "#obsidian/citation-text/present.ts";
import type { NoteScanRecord } from "#worker/citation-index/scan-note.ts";
import { parser, Table } from "@lezer/markdown";

import type { PandocTextSpan as TextSpan } from "@zotlit/templates/pandoc-citation";

import {
  footnoteDefinition,
  footnoteNode,
} from "#worker/citation-index/footnote.ts";

export interface CitekeyMark extends TextSpan {
  citekey: string;
}

const FOOTNOTE_CLASS = "footref";

export function isFootnoteTokenClass(classes: string): boolean {
  return classes.split(" ").includes(FOOTNOTE_CLASS);
}

export const FOOTNOTE_WIDGET_CLASS = `cm-${FOOTNOTE_CLASS}`;

export function citekeyMarks(groups: readonly CitationRange[]): CitekeyMark[] {
  return groups.flatMap((group) =>
    group.keys.map((key) => ({
      citekey: key.citekey,
      start: group.start + key.start + Number(group.source[key.start] === "-"),
      end: group.start + key.end,
    })),
  );
}

export interface StatedCitekeyMark extends CitekeyMark {
  state: CitationKeyState;
}

export function stateCitekeyMarks(
  marks: readonly CitekeyMark[],
  stateOf: KeyStateOf,
): StatedCitekeyMark[] {
  return marks.map((mark) => ({ ...mark, state: stateOf(mark.citekey) }));
}

export interface CitationRange extends TextSpan, CitationSource {}

const markdown = parser.configure([
  Table,
  {
    defineNodes: ["FootnoteMark", footnoteNode],
    parseBlock: [
      {
        ...footnoteDefinition,
        endLeaf(cx, line) {
          return (
            cx.parentType().name === footnoteNode.name && line.baseIndent < 4
          );
        },
      },
    ],
  },
]);
type MarkdownTree = ReturnType<typeof markdown.parse>;

function openGroupStart(
  text: string,
  tree: MarkdownTree,
  { from, to }: { from: number; to: number },
) {
  const open: number[] = [];
  for (let at = from; at < to; at++) {
    const char = text[at];
    if (char === "\\") {
      at++;
      continue;
    }
    if (char !== "[" && char !== "]") continue;
    if (tree.resolve(at, 1).name === "InlineCode") continue;
    if (char === "[") open.push(at);
    else open.pop();
  }
  return open[0] ?? to;
}

export function liveCitations<T extends { start: number }>(
  text: string,
  groups: readonly T[],
) {
  let tree: MarkdownTree | undefined;
  const openByBlock = new Map<number, number>();
  const firstBracket = text.indexOf("[");
  const formatted: T[] = [];
  const unclosed: T[] = [];
  function insideOpenGroup(start: number) {
    if (firstBracket < 0 || start <= firstBracket || text[start] !== "@")
      return false;
    tree ??= markdown.parse(text);
    let block = tree.resolve(start, 1);
    while (
      block.parent &&
      !block.type.is("Block") &&
      block.name !== "TableCell"
    )
      block = block.parent;
    let open = openByBlock.get(block.from);
    if (open === undefined) {
      open = openGroupStart(text, tree, block);
      openByBlock.set(block.from, open);
    }
    return start >= open;
  }
  for (const group of groups) {
    if (insideOpenGroup(group.start)) unclosed.push(group);
    else formatted.push(group);
  }
  return { formatted, unclosed };
}

export function citationRanges(
  text: string,
  groups: NoteScanRecord["citations"],
): CitationRange[] {
  return liveCitations(text, groups).formatted.map(({ start, end, keys }) => ({
    start,
    end,
    source: text.slice(start, end),
    keys: keys.map((key) => ({
      ...key,
      start: key.start - start,
      end: key.end - start,
    })),
  }));
}

export function marksOutside(
  marks: readonly CitekeyMark[],
  replaced: readonly TextSpan[],
): CitekeyMark[] {
  return marks.filter(
    (mark) =>
      !replaced.some(
        ({ start, end }) => mark.start >= start && mark.end <= end,
      ),
  );
}
