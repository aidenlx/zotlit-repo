export { labelFromField } from "./page-label.ts";
export type { PageMarks } from "./page-search.ts";
export { matchingPages, pageMarks } from "./page-search.ts";
export type { PdfText, PdfTextPage } from "./record.ts";
export { DROPPED_HYPHEN, encodePdfText } from "./record.ts";
export type { HeldText } from "./store.ts";
export {
  hasSearchableText,
  syncAttachments,
  settleTexts,
  keepKnownFile,
  keepPdfText,
  openPdfTextStore,
} from "./store.ts";
