import type {
  Alignment,
  Row,
  ListAttributes,
  Citation,
  Inline,
  Block,
  Attr,
} from "#worker/citation-engine/ast.ts";
import type {
  Inline as Parsed,
  Block as ParsedBlock,
  CiteItem,
} from "#worker/citation-reader/ast.ts";

import { regex } from "@zotlit/config/regex";

import { scanCitations } from "#worker/citation-reader/groups.ts";
import { readerOptions } from "#worker/reader.ts";
export function readWrittenCitation(text: string): Citation[] {
  const [group] = scanCitations(text, readerOptions);
  if (!group || group.start !== 0 || group.end !== text.length)
    throw new Error("Expected one written citation");
  return group.items.map(pandocCitation);
}
const empty: Attr = ["", [], []];
export function pandocCitation(x: Omit<CiteItem, "at">): Citation {
  return {
    citationId: x.id,
    citationPrefix: x.prefix.map(inline),
    citationSuffix: x.suffix.map(inline),
    citationMode: {
      t:
        x.mode === "normal"
          ? "NormalCitation"
          : x.mode === "author-in-text"
            ? "AuthorInText"
            : "SuppressAuthor",
    },
    citationNoteNum: x.noteNum,
    citationHash: 0,
  };
}
export function blocks(xs: ParsedBlock[] = []): Block[] {
  return xs.flatMap((x) =>
    x.t === "Html"
      ? blocks(x.blocks)
      : x.t === "Plain" && (x.inlines?.length ?? 0) === 0
        ? []
        : [block(x)],
  );
}
function listItems(items: ParsedBlock[] = []) {
  const tight = items.every((item, i) =>
    item.blocks?.every(
      (b, j) =>
        b.t !== "Para" ||
        (i === items.length - 1 && j === item.blocks!.length - 1),
    ),
  );
  return items.map((item) =>
    blocks(item.blocks).map((b): Block =>
      tight && b.t === "Para" ? { t: "Plain", c: b.c } : b,
    ),
  );
}
function block(x: ParsedBlock): Block {
  const c = x.inlines?.map(inline) ?? [];
  switch (x.t) {
    case "CodeBlock":
      return { t: x.t, c: [x.attr ?? empty, x.text ?? ""] };
    case "RawBlock":
      return { t: x.t, c: [x.format!, x.text!] };
    case "Header":
      return { t: x.t, c: [x.level!, x.attr ?? empty, c] };
    case "DefinitionList":
      return {
        t: x.t,
        c: x.blocks!.flatMap((b, i) =>
          b.t === "Term"
            ? [
                [
                  b.inlines!.map(inline),
                  listItems(x.blocks![i + 1]!.blocks),
                ] as const,
              ]
            : [],
        ),
      };
    case "OrderedList": {
      const { kind, start } = x.list!;
      const [style, delimiter] = kind.split(" ");
      const attrs = [
        start,
        { t: style === "Default" ? "DefaultStyle" : style },
        { t: delimiter === "Default" ? "DefaultDelim" : delimiter },
      ] as ListAttributes;
      return { t: x.t, c: [attrs, listItems(x.blocks)] };
    }
    case "Table": {
      const caption = x.blocks!.find((b) => b.t === "Caption");
      const rows = x
        .blocks!.filter((b) => b.t === "Row")
        .map((row): Row => [
          empty,
          x.columns!.map((_, i) => {
            const cell = row.blocks![i];
            return [
              empty,
              { t: "AlignDefault" },
              1,
              1,
              cell ? [{ t: "Plain", c: cell.inlines!.map(inline) }] : [],
            ];
          }),
        ]);
      const alignment = (spec: string): Alignment => ({
        t: spec.startsWith(":")
          ? spec.endsWith(":")
            ? "AlignCenter"
            : "AlignLeft"
          : spec.endsWith(":")
            ? "AlignRight"
            : "AlignDefault",
      });
      return {
        t: x.t,
        c: [
          empty,
          [
            null,
            caption ? [{ t: "Plain", c: caption.inlines!.map(inline) }] : [],
          ],
          x.columns!.map((spec) => [alignment(spec), { t: "ColWidthDefault" }]),
          [empty, rows.slice(0, 1)],
          [[empty, 0, [], rows.slice(1)]],
          [empty, []],
        ],
      };
    }
    case "HorizontalRule":
      return { t: x.t };
    case "LineBlock":
      return {
        t: x.t,
        c: x.blocks?.map((line) => line.inlines?.map(inline) ?? []) ?? [],
      };
    case "Div":
      return { t: x.t, c: [empty, x.blocks?.map(block) ?? []] };
    case "BlockQuote":
      return { t: x.t, c: x.blocks?.map(block) ?? [] };
    case "BulletList":
      return {
        t: x.t,
        c: listItems(x.blocks),
      };
    case "Plain":
      return { t: x.t, c };
    default:
      return { t: "Para", c };
  }
}
function text(s: string): Inline[] {
  return s
    .split(regex("( *\n *| +)"))
    .filter(Boolean)
    .map((c) =>
      c.includes("\n")
        ? { t: "SoftBreak" }
        : c.startsWith(" ")
          ? { t: "Space" }
          : { t: "Str", c },
    );
}
function inline(x: Parsed): Inline {
  switch (x.t) {
    case "Str":
      return { t: x.t, c: x.c };
    case "Space":
    case "SoftBreak":
    case "LineBreak":
      return { t: x.t };
    case "SingleQuoted":
    case "DoubleQuoted":
      return {
        t: "Quoted",
        c: [
          { t: x.t === "SingleQuoted" ? "SingleQuote" : "DoubleQuote" },
          x.c.map(inline),
        ],
      };
    case "Mark":
    case "Span":
      return { t: "Span", c: [x.attr ?? ["", ["mark"], []], x.c.map(inline)] };
    case "Code":
      return { t: x.t, c: [x.attr ?? empty, x.c] };
    case "Math":
      return {
        t: x.t,
        c: [{ t: x.display ? "DisplayMath" : "InlineMath" }, x.c],
      };
    case "RawInline":
      return { t: x.t, c: [x.format!, x.c] };
    case "Link":
    case "Image":
      return {
        t: x.t,
        c: [
          x.attr ?? (x.wiki ? ["", ["wikilink"], []] : empty),
          x.wiki
            ? text(x.c.map((y) => (y.t === "Str" ? y.c : "")).join(""))
            : x.c.map(inline),
          [x.url, x.title ?? ""],
        ],
      };
    case "Cite":
      return {
        t: x.t,
        c: [x.items.map((i) => pandocCitation(i)), text(x.raw)],
      };
    case "Note":
      return { t: x.t, c: blocks(x.c) };
    case "NoteRef":
    case "TextCite":
    case "Ref":
      throw new Error("Unresolved citation");
    default:
      return { t: x.t, c: x.c.map(inline) };
  }
}
