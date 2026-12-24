export type { CitableLibrary } from "./citations.ts";
export { readCitableLibrary, settleCitations } from "./citations.ts";
export { labelFromField } from "./page-label.ts";
export type { StoredText } from "./page-read.ts";
export {
  storedLabels,
  storedOutline,
  storedRecord,
  storedText,
  textsOfPart,
} from "./page-read.ts";
export type { PageMarks } from "./page-search.ts";
export { matchingPages, pageMarks } from "./page-search.ts";
export type { HeldText } from "./store.ts";
export {
  countSearchablePdfs,
  deletePdfTexts,
  holdsTexts,
  markSourceUsed,
  syncAttachments,
  settleTexts,
  keepKnownFile,
  keepPdfText,
  openPdfTextStore,
} from "./store.ts";
