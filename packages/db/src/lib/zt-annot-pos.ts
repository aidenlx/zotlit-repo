import { Option, Schema, SchemaGetter } from "effect";

export interface AnnotationPositionRaw {
  type?: string;
  [k: string]: unknown;
}

export function readRawPosition(text: string): AnnotationPositionRaw {
  return JSON.parse(text) as AnnotationPositionRaw;
}

const RectSchema = Schema.mutable(
  Schema.Tuple([Schema.Finite, Schema.Finite, Schema.Finite, Schema.Finite]),
);
const RectsSchema = Schema.mutable(Schema.Array(RectSchema));

const pdfInkFields = {
  pageIndex: Schema.Finite,
  width: Schema.Finite,
  paths: Schema.mutable(
    Schema.Array(Schema.mutable(Schema.Array(Schema.Finite))),
  ),
};
const PdfInkSchema = Schema.Struct(pdfInkFields).pipe(
  Schema.decodeTo(
    Schema.Struct({ kind: Schema.Literal("pdf-ink"), ...pdfInkFields }),
    {
      decode: SchemaGetter.transform((o) => ({
        kind: "pdf-ink" as const,
        ...o,
      })),
      encode: SchemaGetter.transform(({ pageIndex, width, paths }) => ({
        pageIndex,
        width,
        paths,
      })),
    },
  ),
);
export type PdfInkPosition = typeof PdfInkSchema.Type;

const pdfTextFields = {
  pageIndex: Schema.Finite,
  rects: RectsSchema,
  fontSize: Schema.Finite,
  rotation: Schema.Finite,
};
const PdfTextSchema = Schema.Struct(pdfTextFields).pipe(
  Schema.decodeTo(
    Schema.Struct({ kind: Schema.Literal("pdf-text"), ...pdfTextFields }),
    {
      decode: SchemaGetter.transform((o) => ({
        kind: "pdf-text" as const,
        ...o,
      })),
      encode: SchemaGetter.transform(
        ({ pageIndex, rects, fontSize, rotation }) => ({
          pageIndex,
          rects,
          fontSize,
          rotation,
        }),
      ),
    },
  ),
);
export type PdfTextPosition = typeof PdfTextSchema.Type;

const pdfRectsFields = {
  pageIndex: Schema.Finite,
  rects: RectsSchema,
  nextPageRects: Schema.optionalKey(Schema.UndefinedOr(RectsSchema)),
};
const PdfRectsSchema = Schema.Struct(pdfRectsFields).pipe(
  Schema.decodeTo(
    Schema.Struct({ kind: Schema.Literal("pdf-rects"), ...pdfRectsFields }),
    {
      decode: SchemaGetter.transform((o) => ({
        kind: "pdf-rects" as const,
        ...o,
      })),
      encode: SchemaGetter.transform(({ pageIndex, rects, nextPageRects }) => ({
        pageIndex,
        rects,
        nextPageRects,
      })),
    },
  ),
);
export type PdfRectsPosition = typeof PdfRectsSchema.Type;

const EpubCfiSchema = Schema.Struct({
  type: Schema.Literal("FragmentSelector"),
  value: Schema.String,
}).pipe(
  Schema.decodeTo(
    Schema.Struct({ kind: Schema.Literal("epub-cfi"), value: Schema.String }),
    {
      decode: SchemaGetter.transform(({ value }) => ({
        kind: "epub-cfi" as const,
        value,
      })),
      encode: SchemaGetter.transform(({ value }) => ({
        type: "FragmentSelector" as const,
        value,
      })),
    },
  ),
);
export type EpubCfiPosition = typeof EpubCfiSchema.Type;

const TextRangeSchema = Schema.Struct({
  start: Schema.Finite,
  end: Schema.Finite,
});

const SnapshotCssSchema = Schema.Struct({
  type: Schema.Literal("CssSelector"),
  value: Schema.String,
  refinedBy: Schema.optionalKey(Schema.UndefinedOr(TextRangeSchema)),
}).pipe(
  Schema.decodeTo(
    Schema.Struct({
      kind: Schema.Literal("snapshot-css"),
      value: Schema.String,
      refinedBy: Schema.optionalKey(TextRangeSchema),
    }),
    {
      decode: SchemaGetter.transform(({ value, refinedBy }) => ({
        kind: "snapshot-css" as const,
        value,
        ...(refinedBy && { refinedBy }),
      })),
      encode: SchemaGetter.transform(({ value, refinedBy }) => ({
        type: "CssSelector" as const,
        value,
        ...(refinedBy && { refinedBy }),
      })),
    },
  ),
);
export type SnapshotCssPosition = typeof SnapshotCssSchema.Type;

const SnapshotTextSchema = Schema.Struct({
  type: Schema.Literal("TextPositionSelector"),
  start: Schema.Finite,
  end: Schema.Finite,
}).pipe(
  Schema.decodeTo(
    Schema.Struct({
      kind: Schema.Literal("snapshot-text"),
      start: Schema.Finite,
      end: Schema.Finite,
    }),
    {
      decode: SchemaGetter.transform(({ start, end }) => ({
        kind: "snapshot-text" as const,
        start,
        end,
      })),
      encode: SchemaGetter.transform(({ start, end }) => ({
        type: "TextPositionSelector" as const,
        start,
        end,
      })),
    },
  ),
);
export type SnapshotTextPosition = typeof SnapshotTextSchema.Type;

export interface UnknownPosition {
  kind: "unknown";
  raw: unknown;
}

const PdfPositionSchema = Schema.Union([
  PdfTextSchema,
  PdfInkSchema,
  PdfRectsSchema,
]);

const SnapshotPositionSchema = Schema.Union([
  SnapshotCssSchema,
  SnapshotTextSchema,
]);

export type AnnotationPosition =
  | PdfRectsPosition
  | PdfInkPosition
  | PdfTextPosition
  | EpubCfiPosition
  | SnapshotCssPosition
  | SnapshotTextPosition
  | UnknownPosition;

export function parseAnnotationPosition(
  rawPos: AnnotationPositionRaw,
  contentType: string,
): AnnotationPosition {
  const schema = schemaForContentType(contentType);
  if (!schema) return { kind: "unknown", raw: rawPos };

  return Option.getOrElse(
    Schema.decodeUnknownOption<Schema.Decoder<AnnotationPosition>>(schema)(
      rawPos,
    ),
    (): AnnotationPosition => ({ kind: "unknown", raw: rawPos }),
  );
}

function schemaForContentType(contentType: string) {
  switch (contentType) {
    case "application/pdf":
      return PdfPositionSchema;
    case "application/epub+zip":
      return EpubCfiSchema;
    case "text/html":
    case "application/xhtml+xml":
      return SnapshotPositionSchema;
    default:
      return null;
  }
}
