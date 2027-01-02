import type { Block, Inline } from "#worker/citation-reader/ast.ts";
import type { Group } from "#worker/citation-reader/groups.ts";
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

import { resolveCitations } from "#worker/citation-reader/groups.ts";
import { parseLocator } from "#worker/citation-reader/locator.ts";
import {
  hiddenNodes,
  mask,
  maskedText,
  noteSyntax,
} from "#worker/note-syntax/syntax.ts";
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
  unusedFootnote?: true;
}

export interface AnnotationOccurrence extends AnnotationLink {
  footnoteRef?: number;
  text: string;
  position: SourcePosition;
  unusedFootnote?: true;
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
  const { source, hidden, tree, hiddenFromKeys, fences } = noteSyntax(text);
  const html: { from: number; to: number }[] = [];
  for (const { from, to } of fences) {
    const line = location(starts, from).line;
    const lineStart = starts[line]!;
    record.ranges.push({
      kind: "fenced-code",
      from,
      to,
      lineStart,
      blankLinePrefix:
        line === 0 || text.slice(starts[line - 1], lineStart).trim() === ""
          ? null
          : text.slice(lineStart, from).replaceAll(/[^>\t ]/g, " "),
    });
  }
  const comments = hidden.map(({ rule, start: from, end: to }) => {
    record.ranges.push({
      kind: rule === "front-matter" || rule === "math" ? rule : "comment",
      from,
      to,
    });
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
      if (hiddenNodes.includes(name)) {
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
  const { groups, resolved, footnotes } = resolveCitations(
    source,
    readerOptions,
    !!projection,
  );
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
        if (occurrence.position.start.offset < from) continue;
        if (reference !== undefined) occurrence.footnoteRef = reference;
        else if (rendering) occurrence.unusedFootnote = true;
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
