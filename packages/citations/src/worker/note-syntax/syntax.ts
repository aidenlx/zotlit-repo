import type { BlockContext, Line, MarkdownExtension } from "@lezer/markdown";
import { InlineContext, parser } from "@lezer/markdown";

import { footnoteDefinition, footnoteNode } from "./footnote.ts";
import { hide } from "./hide.ts";
import { RULES } from "./rules.ts";
import { noteSource } from "./source.ts";

const codeRuns = new WeakMap<
  InlineContext,
  Map<number, { positions: number[]; index: number }>
>();
const mathClosers = new WeakMap<InlineContext, number[]>();
const referenceLabelOpeners = new WeakMap<InlineContext, number>();

const exhaustedHighlights = new WeakSet<InlineContext>();
const markdown = parser.configure({
  remove: ["Emphasis", "HardBreak", "Entity"],
  defineNodes: [
    "WikiLink",
    "Math",
    "FootnoteMark",
    "InlineFootnote",
    "Highlight",
    footnoteNode,
  ],
  parseBlock: [
    footnoteDefinition,
    {
      name: "DisplayMath",
      before: "FencedCode",
      endLeaf(cx, line) {
        return displayMathOpener(cx, line) >= 0;
      },
      parse(cx, line) {
        const opener = displayMathOpener(cx, line);
        if (opener < 0) return false;
        const from = cx.lineStart + opener;
        let at = displayMathStart(line.text, opener);
        if (opener > line.pos) {
          const start = cx.lineStart + line.pos;
          cx.addElement(
            cx.elt(
              "Paragraph",
              start,
              from,
              cx.parser.parseInline(line.text.slice(line.pos, opener), start),
            ),
          );
        }
        const indent = line.baseIndent;
        let markers = 0;
        for (let depth = 0; depth < cx.depth; depth++)
          if (cx.parentType(depth).name === "Blockquote") markers++;
        const inContainer = cx.depth > 1;
        const indentedContainer = cx.parentType().name !== "Blockquote";
        const hasContent = line.text.slice(at).trim().length > 0;
        const lines = [line.text.slice(opener)];
        for (;;) {
          const close = displayMathClose(line.text, at);
          if (close >= 0) {
            cx.addElement(
              cx.elt("Math", from, cx.lineStart + line.text.trimEnd().length),
            );
            cx.nextLine();
            return true;
          }
          const to = cx.lineStart + line.text.length;
          if (
            !cx.nextLine() ||
            (inContainer &&
              hasContent &&
              ((indentedContainer && line.baseIndent < indent) ||
                line.markers.length < markers))
          ) {
            if (inContainer && hasContent) {
              const prose = cx.parser
                .configure({ remove: ["DisplayMath"] })
                .parse(lines.join("\n"));
              for (
                let child = prose.topNode.firstChild;
                child;
                child = child.nextSibling
              )
                cx.addElement(cx.elt(child.toTree(), from + child.from));
            } else cx.addElement(cx.elt("Math", from, to));
            return true;
          }
          lines.push(" ".repeat(line.basePos) + line.text.slice(line.basePos));
          at = line.pos;
        }
      },
    },
  ],
  parseInline: [
    {
      name: "PlainText",
      before: "Escape",
      parse(cx, next, pos) {
        if (!isPlainCharacter(next)) return -1;
        let end = pos + 1;
        while (isPlainCharacter(cx.char(end))) end++;
        return end;
      },
    },
    {
      name: "InlineCode",
      parse(cx, next, pos) {
        if (next !== 96) return -1;
        let runs = codeRuns.get(cx);
        if (!runs) {
          runs = new Map();
          for (let at = pos; at < cx.end; at++) {
            if (cx.char(at) !== 96) continue;
            const start = at;
            while (cx.char(at + 1) === 96) at++;
            const width = at + 1 - start;
            let run = runs.get(width);
            if (!run) runs.set(width, (run = { positions: [], index: 0 }));
            run.positions.push(start);
          }
          codeRuns.set(cx, runs);
        }
        let end = pos + 1;
        while (cx.char(end) === 96) end++;
        for (let width = end - pos; width > 0; width--) {
          const run = runs.get(width);
          if (!run) continue;
          while (
            run.positions[run.index] !== undefined &&
            run.positions[run.index]! < end
          )
            run.index++;
          const close = run.positions[run.index];
          if (close !== undefined)
            return cx.addElement(
              cx.elt("InlineCode", end - width, close + width),
            );
        }
        return end;
      },
    },
    {
      name: "Highlight",
      before: "Link",
      parse(cx, next, pos) {
        if (
          next !== 61 ||
          cx.char(pos + 1) !== 61 ||
          exhaustedHighlights.has(cx)
        )
          return -1;
        let end = pos + 2;
        for (; end < cx.end; end++) {
          if (cx.char(end) === 92) end++;
          else if (cx.char(end) === 61 && cx.char(end + 1) === 61) break;
        }
        if (end >= cx.end) {
          exhaustedHighlights.add(cx);
          return -1;
        }
        return cx.addElement(
          cx.elt(
            "Highlight",
            pos,
            end + 2,
            cx.parser.parseInline(cx.slice(pos + 2, end), pos + 2),
          ),
        );
      },
    },
    {
      name: "ReferenceLabel",
      before: "LinkEnd",
      parse(cx, next, pos) {
        if (next !== 93 || cx.char(pos + 1) !== 91) return -1;
        const start =
          cx.findOpeningDelimiter(InlineContext.linkStart) ??
          cx.findOpeningDelimiter(InlineContext.imageStart);
        if (start !== null && cx.char(cx.getDelimiterAt(start)!.to) !== 94)
          referenceLabelOpeners.set(cx, pos + 1);
        return -1;
      },
    },
    {
      name: "FootnoteReference",
      before: "Link",
      parse(cx, next, pos) {
        if (next !== 91 || cx.char(pos + 1) !== 94) return -1;
        const outer = balancedBracketEnd(cx, pos);
        if (
          outer >= 0 &&
          (cx.char(outer + 1) === 40 || cx.char(outer + 1) === 91)
        )
          return -1;
        for (let end = pos + 2; end < cx.end; end++) {
          const char = cx.char(end);
          if (char === 32 || (char >= 9 && char <= 13)) return -1;
          if (char === 93)
            return cx.addElement(cx.elt("FootnoteMark", pos, end + 1));
        }
        return -1;
      },
    },
    {
      name: "InlineFootnote",
      before: "Link",
      parse(cx, next, pos) {
        if (next !== 94 || cx.char(pos + 1) !== 91) return -1;
        const end = balancedBracketEnd(cx, pos + 1);
        if (end >= 0)
          return cx.addElement(
            cx.elt(
              "InlineFootnote",
              pos,
              end + 1,
              cx.parser.parseInline(cx.slice(pos + 2, end), pos + 2),
            ),
          );
        return -1;
      },
    },
    {
      name: "WikiLink",
      before: "Link",
      parse(cx, next, pos) {
        const open = next === 33 ? pos + 1 : pos;
        if (cx.char(open) !== 91 || cx.char(open + 1) !== 91) return -1;
        if (referenceLabelOpeners.get(cx) === open) return -1;
        for (let at = open + 2; at < cx.end; at++) {
          const char = cx.char(at);
          if (char === 10 || char === 13) return -1;
          if (char === 91 && cx.char(at + 1) === 91) return -1;
          if (char === 93 && cx.char(at + 1) === 93 && at > open + 2) {
            return cx.addElement(cx.elt("WikiLink", pos, at + 2));
          }
        }
        return -1;
      },
    },
    {
      name: "Math",
      before: "Link",
      parse(cx, next, pos) {
        if (next !== 36) return -1;
        const size = cx.char(pos + 1) === 36 ? 2 : 1;
        const first = cx.char(pos + size);
        if (
          size === 1 &&
          (first === 32 || first === 9 || (first >= 48 && first <= 57))
        )
          return -1;
        let closers = mathClosers.get(cx);
        if (!closers) mathClosers.set(cx, (closers = [-1, -1]));
        if (closers[size - 1]! >= pos + size) {
          const close = closers[size - 1]!;
          return close < cx.end
            ? cx.addElement(cx.elt("Math", pos, close + size))
            : -1;
        }
        for (let at = pos + size; at < cx.end; at++) {
          if (cx.char(at) === 92) at++;
          else if (cx.char(at) === 36) {
            if (
              size === 2
                ? cx.char(at + 1) === 36
                : cx.char(at - 1) !== 32 && cx.char(at - 1) !== 9
            ) {
              closers[size - 1] = at;
              return cx.addElement(cx.elt("Math", pos, at + size));
            }
          }
        }
        closers[size - 1] = cx.end;
        return -1;
      },
    },
  ],
});

function balancedBracketEnd(cx: InlineContext, pos: number): number {
  let depth = 1;
  for (let end = pos + 1; end < cx.end; end++) {
    const char = cx.char(end);
    if (char === 92) end++;
    else if (char === 91) depth++;
    else if (char === 93 && --depth === 0) return end;
  }
  return -1;
}

function displayMathOpener(cx: BlockContext, line: Line): number {
  const opener = line.text.indexOf("$$", line.pos);
  if (opener < 0 || (opener !== line.pos && cx.depth === 1)) return -1;
  if (line.text.indexOf("$$", displayMathStart(line.text, opener)) >= 0)
    return -1;
  if (opener !== line.pos) {
    const elements = cx.parser.parseInline(line.text.slice(line.pos), line.pos);
    if (
      elements.some((element) => element.from <= opener && element.to > opener)
    )
      return -1;
  }
  return opener;
}

function displayMathStart(text: string, from: number): number {
  let end = from;
  while (text[end] === "$") end++;
  return end;
}

function displayMathClose(text: string, from: number): number {
  const at = text.indexOf("$", from);
  if (at < 0 || text[at + 1] !== "$") return -1;
  const end = displayMathStart(text, at);
  return text.slice(end).trim() === "" ? at : -1;
}

export const hiddenNodes = [
  "FencedCode",
  "CodeBlock",
  "InlineCode",
  "Math",
  "Frontmatter",
  "HTMLBlock",
  "HTMLTag",
  "Comment",
  "CommentBlock",
  "ProcessingInstruction",
  "ProcessingInstructionBlock",
  "LinkReference",
  "FootnoteMark",
  "QuoteMark",
];

export function noteSyntax(text: string, extension?: MarkdownExtension) {
  const { source, hidden } = hide(noteSource(text), RULES);
  const syntax = noteParser(text);
  const tree = (extension ? syntax.configure(extension) : syntax).parse(text);
  const hiddenFromKeys = hidden.map(({ start, end }) => ({
    from: start,
    to: end,
  }));
  const fences: { from: number; to: number }[] = [];
  tree.iterate({
    enter({ name, from, to }) {
      if (!hiddenNodes.includes(name)) return;
      if (name === "FencedCode") fences.push({ from, to });
      mask(hiddenFromKeys, from, to);
      return false;
    },
  });
  return { source, hidden, tree, hiddenFromKeys, fences };
}

function noteParser(text: string) {
  if (!text.startsWith("---\n") && !text.startsWith("---\r\n")) return markdown;
  const close = /\n---\r?(?=\n|$)/.exec(text);
  if (!close) return markdown;
  const to = close.index + close[0].length;
  return markdown.configure({
    defineNodes: ["Frontmatter"],
    parseBlock: [
      {
        name: "Frontmatter",
        before: "FencedCode",
        parse(cx, line) {
          if (cx.lineStart !== 0) return false;
          while (cx.lineStart + line.text.length < to) cx.nextLine();
          cx.addElement(cx.elt("Frontmatter", 0, to));
          addTrailingParagraph(cx, line, to - cx.lineStart);
          cx.nextLine();
          return true;
        },
      },
    ],
  });
}

function addTrailingParagraph(
  cx: BlockContext,
  line: Line,
  from: number,
): void {
  if (from >= line.text.length) return;
  const start = cx.lineStart + from;
  cx.addElement(
    cx.elt(
      "Paragraph",
      start,
      cx.lineStart + line.text.length,
      cx.parser.parseInline(line.text.slice(from), start),
    ),
  );
}

export function mask(
  body: { from: number; to: number }[],
  from: number,
  to: number,
): void {
  body.push({ from, to });
}

export function maskedText(
  text: string,
  ranges: { from: number; to: number }[],
): string {
  if (ranges.length === 0) return text;
  ranges.sort((a, b) => a.from - b.from);
  const parts: string[] = [];
  let copied = 0;
  let from = ranges[0]!.from;
  let to = ranges[0]!.to;
  const append = () => {
    parts.push(
      text.slice(copied, from),
      text
        .slice(from, to)
        .replaceAll(/[^\r\n]+/g, (run) => " ".repeat(run.length)),
    );
    copied = to;
  };
  for (let index = 1; index < ranges.length; index++) {
    const next = ranges[index]!;
    if (next.from <= to) to = Math.max(to, next.to);
    else {
      append();
      from = next.from;
      to = next.to;
    }
  }
  append();
  parts.push(text.slice(copied));
  return parts.join("");
}

function isPlainCharacter(char: number): boolean {
  return (
    char === 32 ||
    (char >= 48 && char <= 57) ||
    (char >= 65 && char <= 90) ||
    (char >= 97 && char <= 122)
  );
}
