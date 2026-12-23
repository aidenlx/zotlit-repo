export {
  decodePages,
  decodeRecord,
  encodeRecord,
  partOfPage,
} from "./codec.ts";
export type { RecordOptions } from "./extract.ts";
export { extractPageStructure } from "./extract.ts";
export type { PdfDocument, PdfPage } from "./source.ts";
export type {
  DocumentFacts,
  FontFacts,
  GraphicBox,
  LineFacts,
  OutlineEntry,
  PageFacts,
  PageGraphics,
  PageLink,
  PageStructureRecord,
  PageTarget,
  ReadPage,
  TagFacts,
  TagRole,
  TextQuality,
} from "./types.ts";
