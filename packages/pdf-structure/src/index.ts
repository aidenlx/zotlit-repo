export type {
  Rect,
  StructuredChar,
  StructuredPage,
  ZoteroChar,
} from "#chars.ts";
export { structureChars, zoteroChars } from "#chars.ts";
export type { PageLabelSource, PreviousAnnotation } from "#page-label.ts";
export { alignPageLabel, extractPageLabels } from "#page-label.ts";
export type { NearestChar } from "#pointing.ts";
export { nearestChar, offsetBeside, wordAt } from "#pointing.ts";
export type { PrintedLine } from "#printed-lines.ts";
export { printedLines } from "#printed-lines.ts";
export type { PdfPageSource } from "#session.ts";
export { PdfTextStructure } from "#session.ts";
export type {
  PdfInkPosition,
  PdfPosition,
  PdfRectsPosition,
} from "#sort-index.ts";
export { computeSortIndex } from "#sort-index.ts";
export type {
  LayerPoint,
  PagePoint,
  PageText,
  Placement,
  PointerMode,
  PointerSelection,
  RangeAdjustment,
  RangeEnd,
  RangeStep,
  SelectedText,
  SelectionEnd,
  TextLayerSelection,
  TextSelection,
  VisibleRange,
} from "#text-selection.ts";
export {
  annotatableText,
  layerRange,
  readableChars,
  textRange,
} from "#text-selection.ts";
