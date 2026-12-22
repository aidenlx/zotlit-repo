export { labelFromField } from "./page-label.ts";
export type { PageMarks, PageRow } from "./page-search.ts";
export { matchingPages, pageMarks } from "./page-search.ts";
export type { PdfText, PdfTextLine, PdfTextPage } from "./record.ts";
export { DROPPED_HYPHEN, encodePdfText } from "./record.ts";
export type {
  FileStamp,
  HeldText,
  PdfAttachment,
  PdfFile,
  StoredRecord,
} from "./store.ts";
export {
  followAttachments,
  indexTexts,
  keepKnownFile,
  keepPdfText,
  openPdfTextStore,
} from "./store.ts";
