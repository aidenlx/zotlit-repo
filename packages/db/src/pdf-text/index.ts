export type { CitableLibrary } from "./citations.ts";
export { readCitableLibrary, settleCitations } from "./citations.ts";
export type { CitingPaperPdf, PaperCopies } from "./citing-papers.ts";
export {
  citationMarks,
  citingPdfsOf,
  copiesOf,
  papersCiting,
  readPaperCopies,
} from "./citing-papers.ts";
export { labelFromField } from "./page-label.ts";
export type { StoredText } from "./page-read.ts";
export {
  storedLabels,
  storedOutline,
  storedRecord,
  storedText,
  textsOfPart,
} from "./page-read.ts";
export type { PageMarks, PageRow, PageScope } from "./page-search.ts";
export { insidePages, matchingPages, pageMarks } from "./page-search.ts";
export type {
  FileStamp,
  PdfCounter,
  PdfCounts,
  PdfFileState,
  StoredPdfs,
} from "./store.ts";
export {
  deletePdfTexts,
  holdsTexts,
  markSourceUsed,
  pdfCounter,
  syncAttachments,
  settleTexts,
  keepKnownFile,
  keepPdfText,
  openPdfTextStore,
} from "./store.ts";
