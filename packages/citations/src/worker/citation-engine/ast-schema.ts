import { Schema } from "effect";

import type { Block, Inline } from "./ast.ts";

const tag = <const T extends string>(...tags: readonly T[]) =>
  Schema.Struct({ t: Schema.Literals(tags) });

const node = <const T extends string, C extends Schema.Constraint>(
  t: T,
  c: C,
) => Schema.Struct({ t: Schema.Literal(t), c });

export const Inlines = Schema.Array(
  Schema.suspend((): Schema.Codec<Inline> => InlineSchema),
);
export const BlocksSchema = Schema.Array(
  Schema.suspend((): Schema.Codec<Block> => BlockSchema),
);
const Items = Schema.Array(BlocksSchema);

const Attr = Schema.Tuple([
  Schema.String,
  Schema.Array(Schema.String),
  Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
]);
const Target = Schema.Tuple([Schema.String, Schema.String]);
const Raw = Schema.Tuple([Schema.String, Schema.String]);

const Citation = Schema.Struct({
  citationId: Schema.String,
  citationPrefix: Inlines,
  citationSuffix: Inlines,
  citationMode: tag("AuthorInText", "SuppressAuthor", "NormalCitation"),
  citationNoteNum: Schema.Int,
  citationHash: Schema.Int,
});

const InlineSchema = Schema.Union([
  node("Str", Schema.String),
  node("Emph", Inlines),
  node("Underline", Inlines),
  node("Strong", Inlines),
  node("Strikeout", Inlines),
  node("Superscript", Inlines),
  node("Subscript", Inlines),
  node("SmallCaps", Inlines),
  node("Quoted", Schema.Tuple([tag("SingleQuote", "DoubleQuote"), Inlines])),
  node("Cite", Schema.Tuple([Schema.Array(Citation), Inlines])),
  node("Code", Schema.Tuple([Attr, Schema.String])),
  tag("Space"),
  tag("SoftBreak"),
  tag("LineBreak"),
  node("Math", Schema.Tuple([tag("DisplayMath", "InlineMath"), Schema.String])),
  node("RawInline", Raw),
  node("Link", Schema.Tuple([Attr, Inlines, Target])),
  node("Image", Schema.Tuple([Attr, Inlines, Target])),
  node("Note", BlocksSchema),
  node("Span", Schema.Tuple([Attr, Inlines])),
]);

const ListAttributes = Schema.Tuple([
  Schema.Int,
  tag(
    "DefaultStyle",
    "Example",
    "Decimal",
    "LowerRoman",
    "UpperRoman",
    "LowerAlpha",
    "UpperAlpha",
  ),
  tag("DefaultDelim", "Period", "OneParen", "TwoParens"),
]);

const Caption = Schema.Tuple([Schema.NullOr(Inlines), BlocksSchema]);
const Alignment = tag("AlignLeft", "AlignRight", "AlignCenter", "AlignDefault");
const ColWidth = Schema.Union([
  node("ColWidth", Schema.Finite),
  tag("ColWidthDefault"),
]);
const Cell = Schema.Tuple([
  Attr,
  Alignment,
  Schema.Int,
  Schema.Int,
  BlocksSchema,
]);
const Rows = Schema.Array(Schema.Tuple([Attr, Schema.Array(Cell)]));

const BlockSchema = Schema.Union([
  node("Plain", Inlines),
  node("Para", Inlines),
  node("LineBlock", Schema.Array(Inlines)),
  node("CodeBlock", Schema.Tuple([Attr, Schema.String])),
  node("RawBlock", Raw),
  node("BlockQuote", BlocksSchema),
  node("OrderedList", Schema.Tuple([ListAttributes, Items])),
  node("BulletList", Items),
  node("DefinitionList", Schema.Array(Schema.Tuple([Inlines, Items]))),
  node("Header", Schema.Tuple([Schema.Int, Attr, Inlines])),
  tag("HorizontalRule"),
  node(
    "Table",
    Schema.Tuple([
      Attr,
      Caption,
      Schema.Array(Schema.Tuple([Alignment, ColWidth])),
      Schema.Tuple([Attr, Rows]),
      Schema.Array(Schema.Tuple([Attr, Schema.Int, Rows, Rows])),
      Schema.Tuple([Attr, Rows]),
    ]),
  ),
  node("Figure", Schema.Tuple([Attr, Caption, BlocksSchema])),
  node("Div", Schema.Tuple([Attr, BlocksSchema])),
]);
