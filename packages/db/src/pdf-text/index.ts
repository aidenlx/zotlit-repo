export type { CitableLibrary } from "./citations.ts";
export { readCitableLibrary, settleCitations } from "./citations.ts";
export type { CitationPlaceInPdf } from "./citation-places.ts";
export { citationPlacesIn } from "./citation-places.ts";
export {
  CLOUD_SOURCE,
  cloudPdfTexts,
  hasTextsOfOtherVersion,
  keepCloudPdfText,
  matchCloudPdfs,
  matchedLibraryGeneration,
  openCloudPdfHolders,
  unheldCloudPdfs,
} from "./cloud-holders.ts";
export type {
  CitationPair,
  CitingPaperPdf,
  CitingPdf,
  OnePaper,
  PaperCopies,
} from "./citing-papers.ts";
export {
  citationsOfPairs,
  citedItemsOf,
  citingPdfsOf,
  copiesOf,
  papersCitedBy,
  papersCiting,
  readPaperCopies,
  textsOfPdfsOf,
} from "./citing-papers.ts";
export { labelFromField } from "./page-label.ts";
export type { StoredText } from "./page-read.ts";
export {
  storedLabels,
  storedOutline,
  storedParts,
  storedText,
  viewsOfPart,
} from "./page-read.ts";
export type { PageMarks, PageRow, PageScope } from "./page-search.ts";
export {
  insidePages,
  matchingPages,
  MOST_PAGES_WITH_PARTS,
  pageMarks,
  pagesLikePhrase,
  pagesWithPhrase,
} from "./page-search.ts";
export type { LoosePhrase, PhraseParts } from "./loose-phrase.ts";
export { loosePhrases } from "./loose-phrase.ts";
export type {
  FileOfText,
  FileStamp,
  PdfCounter,
  PdfCounts,
  PdfFileState,
  StoredPdfs,
} from "./store.ts";
export {
  deletePdfTexts,
  filesOfTexts,
  heldUntilWrite,
  holdsTexts,
  markSourceUsed,
  pdfCounter,
  syncAttachments,
  settleTexts,
  keepKnownFile,
  keepPdfText,
  openPdfTextStore,
  pdfsWithText,
  storedMd5,
} from "./store.ts";
