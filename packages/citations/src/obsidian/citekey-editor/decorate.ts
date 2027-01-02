import type {
  CitationKeyState,
  CitationSource,
  KeyStateOf,
} from "#obsidian/citation-text/present.ts";
import type { NoteScanRecord } from "#worker/citation-index/scan-note.ts";
import type { MarkdownExtension } from "@lezer/markdown";
import { Table } from "@lezer/markdown";

import type { PandocTextSpan as TextSpan } from "@zotlit/templates/pandoc-citation";

import {
  footnoteDefinition,
  footnoteNode,
} from "#worker/citation-index/footnote.ts";
import { maskedText, noteSyntax } from "#worker/citation-index/scan-note.ts";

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

const editorSyntax: MarkdownExtension = [
  Table,
  {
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
];

function draftBlock(text: string, from: number, to: number) {
  const open: number[] = [];
  const continuations = new Set<number>();
  for (let at = from; at < to; at++) {
    const char = text[at];
    if (char === "\\") at++;
    else if (char === "[") open.push(at);
    else if (char === "]") open.pop();
    else if (char === ";") {
      while (at + 1 < to && text[at + 1]!.trim() === "") at++;
      continuations.add(at + 1);
    }
  }
  return { openings: new Set(open), continuations, draft: false };
}

function draftClassifier(text: string) {
  const { tree, hiddenFromKeys } = noteSyntax(text, editorSyntax);
  const visible = maskedText(text, hiddenFromKeys);
  const blocks = new Map<number, ReturnType<typeof draftBlock>>();
  return (start: number) => {
    let node = tree.resolve(start, 1);
    while (node.parent && !node.type.is("Block") && node.name !== "TableCell")
      node = node.parent;
    let block = blocks.get(node.from);
    if (!block) {
      block = draftBlock(visible, node.from, node.to);
      blocks.set(node.from, block);
    }
    block.draft =
      (visible[start] === "@" || visible.startsWith("-@", start)) &&
      (block.openings.has(start - 1) ||
        (block.draft && block.continuations.has(start)));
    return block.draft;
  };
}

export function liveCitations<T extends { start: number }>(
  text: string,
  groups: readonly T[],
) {
  let isDraft: ReturnType<typeof draftClassifier> | undefined;
  const formatted: T[] = [];
  const unclosed: T[] = [];
  for (const group of groups) {
    if (!isDraft && text[group.start - 1] === "[")
      isDraft = draftClassifier(text);
    if (isDraft?.(group.start)) unclosed.push(group);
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
