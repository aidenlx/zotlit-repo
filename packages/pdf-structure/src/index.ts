export type {
  AnchorResolution,
  DurableAnchor,
  LocatorHint,
  PageQualityStatus,
  PdfLocator,
  UnresolvableReason,
} from "@zotlit/shared/anchor";
export {
  formatAnchorSubpath,
  parseAnchorSubpath,
} from "@zotlit/shared/anchor-link";
export { passageLabel } from "@zotlit/shared/passage-label";
export { isGarbled } from "@zotlit/shared/page-quality";
export { sentencesOf } from "@zotlit/shared/sentence";
export { foldChinese } from "@zotlit/shared/text-norm";

export type {
  AnchorChar,
  AnchorPage,
  PdfRun,
  PdfSpan,
} from "#anchor/page-run.ts";
export type { AnchorDocument, WrittenAnchor } from "#anchor/resolve.ts";
export { PdfAnchorResolver } from "#anchor/resolve.ts";
export type { SentenceCandidate } from "#anchor/sentence.ts";
export {
  LONGEST_PASSAGE_CHARACTERS,
  displayIssue,
  pageSentences,
  sentenceAt,
  sentencesAround,
} from "#anchor/sentence.ts";
export { positionOfSpan } from "#anchor/zotero-interop.ts";
export type {
  Rect,
  StructuredChar,
  StructuredPage,
  ZoteroChar,
} from "#chars.ts";
export { isLostText, structureChars, zoteroChars } from "#chars.ts";
export type { TextColumn } from "#columns.ts";
export { isVertical, textColumns } from "#columns.ts";
export type { PageLabelSource, PreviousAnnotation } from "#page-label.ts";
export { alignPageLabel, extractPageLabels } from "#page-label.ts";
export type { MovingEnd, NearestChar, WordCutter } from "#pointing.ts";
export {
  endWithBrackets,
  nearestChar,
  offsetBeside,
  wordAt,
} from "#pointing.ts";
export type { PdfPageSource } from "#session.ts";
export { PdfTextStructure } from "#session.ts";
export type {
  PdfInkPosition,
  PdfPosition,
  PdfRectsPosition,
} from "#sort-index.ts";
export { computeSortIndex } from "#sort-index.ts";
export type { PageOfItems } from "#text-items.ts";
export { pageEndsInBlocks } from "#text-items.ts";
export type {
  LayerPoint,
  PagePoint,
  PageRange,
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
  isWordBreakingHyphen,
  joinLines,
  joinPages,
  layerRange,
  offsetsByRects,
  placeText,
  readableChars,
  selectedRanges,
  textRange,
  visibleRange,
} from "#text-selection.ts";
