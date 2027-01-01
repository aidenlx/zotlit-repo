import type { Block, Inline } from "#worker/citation-reader/ast.ts";
import type { Group } from "#worker/citation-reader/groups.ts";
import type { BlockContext, Line } from "@lezer/markdown";
import { InlineContext, parser } from "@lezer/markdown";
import { decodeHTMLStrict } from "entities/decode";

import { parseCitationFragment } from "@zotlit/plugin-kernel/worker/citation-fragment.ts";
import {
  linktextTitle,
  markdownLinktext,
} from "@zotlit/plugin-kernel/worker/linktext.ts";
import type { ScannedPandocCitation } from "@zotlit/templates/pandoc-citation";

import { align } from "./align.ts";
import type { AnnotationLink } from "./annotation-link.ts";
import { classifyAnnotationLink } from "./annotation-link.ts";
import { MARKDOWN_ESCAPE_OR_REFERENCE, MARKUP, normalize } from "./display.ts";
import { pandocCitation } from "./pandoc.ts";

import { hide } from "#worker/citation-reader-obsidian/hide.ts";
import { RULES } from "#worker/citation-reader-obsidian/rules.ts";
import { resolveCitations } from "#worker/citation-reader/groups.ts";
import { parseLocator } from "#worker/citation-reader/locator.ts";
import { noteSource } from "#worker/citation-reader/source.ts";
import { readerOptions } from "#worker/reader.ts";

export interface SourceLocation {
  line: number;
  col: number;
  offset: number;
}

export interface SourcePosition {
  start: SourceLocation;
  end: SourceLocation;
}

export interface NoteCitationOccurrence {
  footnoteRef?: number;
  kind: "citekey" | "wikilink";
  raw: string;
  fragment?: string;
  position: SourcePosition;
}

export interface AnnotationOccurrence extends AnnotationLink {
  footnoteRef?: number;
  text: string;
  position: SourcePosition;
}

export interface NoteScanRecord {
  escapes?: { at: number; length: number; value: string }[];
  ranges: (
    | {
        kind: "comment" | "text-dollar" | "front-matter" | "math";
        from: number;
        to: number;
      }
    | {
        kind: "fenced-code";
        from: number;
        to: number;
        lineStart: number;
        blankLinePrefix: string | null;
      }
  )[];
  links: {
    kind: "wikilink" | "link";
    embedded: boolean;
    target: string;
    position: SourcePosition;
  }[];
  citations: (ScannedPandocCitation & {
    pandoc: ReturnType<typeof pandocCitation>[];
    inFootnote?: true;
    display?: string | null;
    keys: { citekey: string; start: number; end: number }[];
  })[];
  citekeys: NoteCitationOccurrence[];
  wikilinks: NoteCitationOccurrence[];
  malformedWikilinks: { occurrence: NoteCitationOccurrence }[];
  annotations: AnnotationOccurrence[];
  malformedAnnotationCitations: {
    destination: string;
    position: SourcePosition;
  }[];
}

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
    {
      name: "FootnoteDefinition",
      composite(_cx, line, indent) {
        if (line.indent < indent && line.pos < line.text.length) return false;
        line.moveBaseColumn(indent);
        return true;
      },
    },
  ],
  parseBlock: [
    {
      name: "FootnoteDefinition",
      before: "LinkReference",
      parse(cx, line) {
        if (!line.text.startsWith("[^", line.pos)) return false;
        const end = line.text.indexOf("]", line.pos + 2);
        if (end < 0 || line.text[end + 1] !== ":") return false;
        const from = cx.lineStart + line.pos;
        cx.startComposite("FootnoteDefinition", line.pos, line.indent + 4);
        line.addMarker(cx.elt("FootnoteMark", from, cx.lineStart + end + 2));
        line.moveBase(end + 2);
        return null;
      },
    },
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

export function scanNote(text: string): NoteScanRecord {
  return readNote(text);
}
export function scanForRendering(text: string): NoteScanRecord {
  const record = readNote(text, { rendering: true });
  if (!text.includes("@")) return record;
  for (const match of text.matchAll(MARKDOWN_ESCAPE_OR_REFERENCE)) {
    const value = match[1] ?? decodeHTMLStrict(match[0]);
    if (value !== match[0])
      (record.escapes ??= []).push({
        at: match.index,
        length: match[0].length,
        value,
      });
  }
  return record;
}
function readNote(
  text: string,
  {
    projection,
    rendering,
  }: { projection?: Projection; rendering?: boolean } = {},
): NoteScanRecord {
  const record: NoteScanRecord = {
    ranges: [],
    links: [],
    citations: [],
    citekeys: [],
    wikilinks: [],
    malformedWikilinks: [],
    annotations: [],
    malformedAnnotationCitations: [],
  };
  if (text.length === 0 || /^[A-Za-z][A-Za-z0-9 ,.!?;:]*$/.test(text))
    return record;
  const starts = [0];
  for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1))
    starts.push(at + 1);
  const position = (from: number, to: number): SourcePosition => ({
    start: location(starts, from),
    end: location(starts, to),
  });
  const hiddenFromKeys: { from: number; to: number }[] = [];
  const { source, hidden } = hide(noteSource(text), RULES);
  const html: { from: number; to: number }[] = [];

  const tree = noteParser(text).parse(text);
  tree.iterate({
    enter({ name, from, to }) {
      if (
        ["FencedCode", "CodeBlock", "InlineCode", "Frontmatter"].includes(name)
      ) {
        if (name === "FencedCode") {
          const line = location(starts, from).line;
          const lineStart = starts[line]!;
          record.ranges.push({
            kind: "fenced-code",
            from,
            to,
            lineStart,
            blankLinePrefix:
              line === 0 ||
              text.slice(starts[line - 1], lineStart).trim() === ""
                ? null
                : text.slice(lineStart, from).replaceAll(/[^>\t ]/g, " "),
          });
        }
        mask(hiddenFromKeys, from, to);

        return false;
      }
    },
  });
  const comments = hidden.map(({ rule, start: from, end: to }) => {
    record.ranges.push({
      kind: rule === "front-matter" || rule === "math" ? rule : "comment",
      from,
      to,
    });
    mask(hiddenFromKeys, from, to);
    return { from, to };
  });
  let commentIndex = 0;
  tree.iterate({
    enter({ name, from, to, node }) {
      if (
        node.parent?.name === "Link" &&
        node.parent.getChild("URL") &&
        name !== "Image" &&
        name !== "WikiLink"
      )
        return false;
      while (comments[commentIndex] && comments[commentIndex]!.to <= from)
        commentIndex++;
      const comment = comments[commentIndex];
      if (
        ["WikiLink", "Link", "Image", "Autolink"].includes(name) &&
        comment &&
        comment.from <= from &&
        comment.to > from
      ) {
        mask(hiddenFromKeys, from, to);
        return false;
      }
      if (
        [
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
        ].includes(name)
      ) {
        mask(hiddenFromKeys, from, to);
        if (name === "HTMLBlock") html.push({ from, to });
        return false;
      }
      if (name === "WikiLink") {
        const raw = text.slice(from, to);
        const embedded = raw.startsWith("!");
        const content = raw.slice(embedded ? 3 : 2, -2);
        let target = content.split("|")[0]!;
        if (target.endsWith("\\")) target = target.slice(0, -1);
        target = target.replaceAll("\u00a0", " ").trim();
        record.links.push({
          kind: "wikilink",
          embedded,
          target,
          position: position(from, to),
        });
        if (raw.startsWith("[[") && !raw.includes("|")) {
          const link = target;
          const hash = link.indexOf("#");
          const path = hash < 0 ? link : link.slice(0, hash);
          const subpath = hash < 0 ? "" : link.slice(hash);
          const occurrence: NoteCitationOccurrence = {
            kind: "wikilink",
            raw: path,
            position: position(from, to),
          };
          if (path && subpath === "") record.wikilinks.push(occurrence);
          else if (path && subpath.startsWith("#cite:")) {
            if (parseCitationFragment(subpath.slice(6)).ok)
              record.wikilinks.push({
                ...occurrence,
                fragment: subpath.slice(6),
              });
            else record.malformedWikilinks.push({ occurrence });
          }
        }
        mask(hiddenFromKeys, from, to);
        return false;
      }
      if (name === "Link" || name === "Image" || name === "Autolink") {
        const url = node.getChild("URL");
        if (!url) return;
        let destination = text.slice(url.from, url.to);
        if (destination.startsWith("<")) destination = destination.slice(1, -1);
        else if (name !== "Autolink") {
          const titleAt = destination.lastIndexOf("\u00a0");
          const quote = destination[titleAt + 1];
          if (
            titleAt > 0 &&
            (quote === '"' || quote === "'") &&
            destination.endsWith(quote) &&
            destination.length > titleAt + 2
          )
            destination = destination.slice(0, titleAt);
        }
        if (name !== "Autolink")
          destination = destination.replace(
            MARKDOWN_ESCAPE_OR_REFERENCE,
            (match, escaped: string | undefined) =>
              escaped ?? decodeHTMLStrict(match),
          );
        const target =
          name === "Autolink" ? null : markdownLinktext(destination);
        if (target !== null)
          record.links.push({
            kind: "link",
            embedded: name === "Image",
            target,
            position: position(from, to),
          });
        const marks = node.getChildren("LinkMark");
        const linkText =
          name === "Autolink"
            ? text.slice(url.from, url.to)
            : text.slice(from + (name === "Image" ? 2 : 1), marks[1]!.from);
        const classified = classifyAnnotationLink(
          destination,
          name === "Autolink"
            ? { kind: "autolink" }
            : name === "Image"
              ? { kind: "image" }
              : { kind: "link", text: linkText },
        );
        if (classified?.form === "malformed") {
          record.malformedAnnotationCitations.push({
            destination,
            position: position(from, to),
          });
        } else if (classified) {
          record.annotations.push({
            ...classified,
            text: linkText,
            position: position(from, to),
          });
        }
        mask(hiddenFromKeys, from, to);
        return name === "Link" ? undefined : false;
      }
    },
  });
  const visible = maskedText(text, hiddenFromKeys);
  for (let at = 0; at < visible.length; at++) {
    if (visible[at] === "\\") at++;
    else if (visible[at] === "$")
      record.ranges.push({ kind: "text-dollar", from: at, to: at + 1 });
  }
  const hasFootnoteLinks =
    text.includes("[^") &&
    (record.wikilinks.length > 0 || record.annotations.length > 0);
  if (!text.includes("@") && !hasFootnoteLinks) return record;
  const { groups, resolved, footnotes, unusedFootnotes } = resolveCitations(
    source,
    readerOptions,
    !!projection,
  );
  if (rendering && hasFootnoteLinks && unusedFootnotes.size > 0) {
    const ranges = [...unusedFootnotes].sort(([a], [b]) => a - b);
    function included<T extends { position: SourcePosition }>(links: T[]) {
      let index = 0;
      return links.filter(({ position }) => {
        const offset = position.start.offset;
        while (index < ranges.length && ranges[index]![1] <= offset) index++;
        return index === ranges.length || offset < ranges[index]![0];
      });
    }
    record.wikilinks = included(record.wikilinks);
    record.annotations = included(record.annotations);
  }
  const displays = new Map(
    groups.map((group) => [group.start, visibleGroup(group, text, projection)]),
  );
  if (projection) project(resolved, displays, projection);
  for (const group of groups) {
    const items = group.items.map((item) => {
      const suppressAuthor = item.mode === "suppress-author";
      const prefix = item.prefix.map(markdownInline).join("");
      const suffix = (
        item.locator ? parseLocator(item.suffix).rest : item.suffix
      )
        .map(markdownInline)
        .join("");
      return {
        citationKey: item.id,
        mode: item.mode,
        suppressAuthor,
        start: item.start - Number(suppressAuthor),
        end: item.end,
        prefix: prefix ? `${prefix} ` : null,
        suffix: suffix || null,
        locator: item.locator,
      };
    });
    const citation = {
      start: group.start,
      end: group.end,
      mode: items[0]!.mode,
      items,
    };
    record.citations.push({
      ...(group.inFootnote && { inFootnote: true as const }),
      ...citation,
      pandoc: group.items.map(pandocCitation),
      display: html.some((r) => r.from <= group.start && r.to > group.start)
        ? null
        : (displays.get(group.start) ?? null),
      keys: citation.items.map(({ citationKey, start, end }) => ({
        citekey: citationKey,
        start,
        end,
      })),
    });
    for (const item of citation.items)
      record.citekeys.push({
        kind: "citekey",
        raw: item.citationKey,
        position: position(item.start, item.end),
      });
  }
  if (footnotes.size > 0) {
    const occurrences = [
      ...record.citekeys,
      ...record.wikilinks,
      ...record.annotations,
    ].sort((a, b) => a.position.start.offset - b.position.start.offset);
    let index = 0;
    for (const [from, { to, reference }] of [...footnotes].sort(
      ([a], [b]) => a - b,
    )) {
      while (
        index < occurrences.length &&
        occurrences[index]!.position.start.offset < to
      ) {
        const occurrence = occurrences[index++]!;
        if (occurrence.position.start.offset >= from)
          occurrence.footnoteRef = reference;
      }
    }
  }
  return record;
}

interface Projection {
  body: string;
  notes: string;
  starts: Map<number, number>;
  keyOffsets: Map<number, number>;
}
function project(
  blocks: Block[],
  displays: Map<number, string>,
  output: Projection,
) {
  function visit(block: Block, stream: "body" | "notes") {
    function inline(x: Inline): void {
      if (x.t === "Note") {
        for (const child of x.c) visit(child, "notes");
        return;
      }
      if (x.t === "Cite") {
        if (output.starts.has(x.start)) return;
        output.starts.set(x.start, output[stream].length);
        output[stream] += normalize(displays.get(x.start) ?? x.raw);
      } else if (x.t !== "Image" && "c" in x && typeof x.c !== "string")
        x.c.forEach(inline);
      else output[stream] += normalize(visibleInline(x));
    }
    block.inlines?.forEach(inline);
    block.blocks?.forEach((child) => visit(child, stream));
  }
  for (const block of blocks) visit(block, "body");
}

function visibleInline(x: Inline): string {
  switch (x.t) {
    case "Image":
    case "Note":
      return "";
    case "Cite":
      return x.raw;
    case "Math":
      return "\uFFFC";
    case "Code":
    case "Str":
      return x.c;
    case "RawInline":
      return "";
    case "Link": {
      const title = x.c.map(visibleInline).join("");
      return x.wiki && x.url === title ? linktextTitle(title) : title;
    }
    case "Mark": {
      const title = x.c.map(visibleInline).join("");
      return title.slice(title ? highlightColor(title, 0).length : 0);
    }
    case "SingleQuoted":
      return `'${x.c.map(visibleInline).join("")}'`;
    case "DoubleQuoted":
      return `"${x.c.map(visibleInline).join("")}"`;
    default:
      return "c" in x ? x.c.map(visibleInline).join("") : " ";
  }
}
function visibleGroup(group: Group, text: string, projection?: Projection) {
  const bracket = text[group.start] === "[";
  const closes = text[group.end - 1] === "]";
  let value = bracket ? "[" : "";
  let length = value.length;
  function append(part: string) {
    value += part;
    if (projection) length += normalize(part).length;
  }
  group.items.forEach((item, i) => {
    const textual = !bracket && i === 0;
    if (i > 0 && (bracket || i > 1 || !value.endsWith("["))) append(";");
    if (!textual) append(item.prefix.map(visibleInline).join(""));
    const suppressed = item.mode === "suppress-author";
    projection?.keyOffsets.set(item.start - Number(suppressed), length);
    if (suppressed) append("-");
    append(text[item.start + 1] === "{" ? `@{${item.id}}` : `@${item.id}`);
    if (textual && closes) append("[");
    if (!textual || closes) append(item.suffix.map(visibleInline).join(""));
  });
  return closes ? `${value}]` : value;
}

function markdownInline(x: Inline): string {
  switch (x.t) {
    default:
      break;
    case "Str":
    case "RawInline":
      return x.c;
    case "Space":
      return " ";
    case "SoftBreak":
      return "\n";
    case "LineBreak":
      return "  \n";
    case "Math":
      return `$${x.c}$`;
    case "Code": {
      const ticks = "`".repeat(
        1 + Math.max(0, ...Array.from(x.c.matchAll(/`+/g), (m) => m[0].length)),
      );
      return ticks + x.c + ticks;
    }
    case "Cite":
      return x.raw;
    case "Note":
      return `^[${x.c
        .flatMap((b) => b.inlines ?? [])
        .map(markdownInline)
        .join("")}]`;
    case "NoteRef":
    case "TextCite":
    case "Ref":
      throw new Error("Unresolved citation affix");
  }
  const inner = x.c.map(markdownInline).join("");
  switch (x.t) {
    case "Link":
    case "Image": {
      const image = x.t === "Image" ? "!" : "";
      if (x.wiki) {
        const target = x.url.replace(/\\$/, "").trim();
        const title = inner === x.url ? linktextTitle(target) : inner.trim();
        return `${image}[[${target}${
          image && inner === x.url ? "" : `|${title}`
        }]]`;
      }
      return inner === x.url || x.url === `mailto:${inner}`
        ? `<${inner}>`
        : `${image}[${inner}](${x.url})`;
    }
    case "Mark": {
      const { color, length } = inner
        ? highlightColor(inner, 0)
        : { color: "", length: 0 };
      return `<span class="mark"${
        color ? ` data-highlight="${color}"` : ""
      }>${inner.slice(length)}</span>`;
    }
    case "SingleQuoted":
      return `‘${inner}’`;
    case "DoubleQuoted":
      return `“${inner}”`;
    case "Underline":
      return `<u>${inner}</u>`;
    case "SmallCaps":
      return `<span class="smallcaps">${inner}</span>`;
    case "Span":
      return `<span>${inner}</span>`;
    default: {
      const mark = {
        Emph: "*",
        Strong: "**",
        Strikeout: "~~",
        Subscript: "~",
        Superscript: "^",
      }[x.t];
      return mark + inner + mark;
    }
  }
}

const HIGHLIGHT_COLORS: Readonly<Record<string, string>> = {
  "🔴": "red",
  "🟥": "red",
  "🟠": "orange",
  "🟧": "orange",
  "🟡": "yellow",
  "🟨": "yellow",
  "🟢": "green",
  "🟩": "green",
  "🔵": "blue",
  "🟦": "blue",
  "🟣": "purple",
  "🟪": "purple",
};

function highlightColor(
  text: string,
  at: number,
): { color: string; length: number } {
  const mark = String.fromCodePoint(text.codePointAt(at)!);
  const color = HIGHLIGHT_COLORS[mark];
  return color === undefined
    ? { color: "", length: 0 }
    : { color, length: mark.length };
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

function mask(
  body: { from: number; to: number }[],
  from: number,
  to: number,
): void {
  body.push({ from, to });
}

function maskedText(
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

function location(starts: readonly number[], offset: number): SourceLocation {
  let low = 0,
    high = starts.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (starts[mid]! > offset) high = mid - 1;
    else low = mid;
  }
  return { line: low, col: offset - starts[low]!, offset };
}

export interface ElementCitation {
  start: number;
  source: string;
  display: string;
  from: number;
  to: number;
  note: boolean;
  keys: NoteScanRecord["citations"][number]["keys"];
}

export interface ElementInput {
  markdown: string;
  visible?: { body: string; notes: string };
}
export function scanElement({
  markdown: text,
  visible,
}: ElementInput): ElementCitation[] {
  const projection: Projection = {
    body: "",
    notes: "",
    starts: new Map(),
    keyOffsets: new Map(),
  };
  const record = readNote(text, visible ? { projection } : {});
  const body = visible && align(projection.body, visible.body);
  const notes = visible && align(projection.notes, visible.notes);
  const found: ElementCitation[] = [];
  for (const { start, end, display, keys, inFootnote } of record.citations) {
    if (display == null) continue;
    const outer = found.at(-1);
    if (
      !visible &&
      outer &&
      outer.start <= start &&
      end <= outer.start + outer.source.length
    )
      continue;
    const note = !!inFootnote;
    let from = start,
      to = end;
    if (visible) {
      const at = projection.starts.get(start);
      if (at === undefined) continue;
      const map = (note ? notes : body)!;
      const value = normalize(display);
      from = map(at);
      to = map(at + value.length - 1) + 1;
      const target = note ? visible.notes : visible.body;
      const drawn = (start: number, end?: number) =>
        value
          .slice(start, end)
          .replaceAll(MARKUP, (mark, i: number) =>
            map(at + start + i) < 0 ? "" : mark,
          );

      if (
        !keys.every((key, i) => {
          const token = normalize(text.slice(key.start, key.end));
          const index = projection.keyOffsets.get(key.start);
          if (index === undefined) return false;
          const cursor = index + token.length;
          const first = map(at + index);
          if (
            first < 0 ||
            !target.startsWith(token, first) ||
            map(at + cursor - 1) !== first + token.length - 1
          )
            return false;
          // Extend an aligned key through the text on either side of an ambiguous edit, less the markup that Obsidian did not show.
          if (i === 0) {
            const lead = drawn(0, index);
            if (target.endsWith(lead, first)) from = first - lead.length;
          }
          if (i === keys.length - 1) {
            const rest = drawn(index);
            if (target.startsWith(rest, first)) to = first + rest.length;
          }
          return true;
        })
      )
        continue;
      if (from < 0 || to <= from) continue;
    }
    found.push({
      start,
      source: text.slice(start, end),
      display,
      from,
      to,
      note,
      keys: keys.map((key) => ({
        ...key,
        start: key.start - start,
        end: key.end - start,
      })),
    });
  }
  return found;
}
