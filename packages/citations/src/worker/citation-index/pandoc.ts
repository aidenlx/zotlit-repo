import type {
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
function block(x: ParsedBlock): Block {
  const c = x.inlines?.map(inline) ?? [];
  switch (x.t) {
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
        c: x.blocks?.map((item) => item.blocks?.map(block) ?? []) ?? [],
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
      return { t: x.t, c: x.c.map(block) };
    case "NoteRef":
    case "TextCite":
    case "Ref":
      throw new Error("Unresolved citation");
    default:
      return { t: x.t, c: x.c.map(inline) };
  }
}
