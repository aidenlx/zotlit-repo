import "./oracle-start.js";

export { getPageLabels } from "./pdf.js/src/core/module/page-label.js";
export { getStructuredChars } from "./pdf.js/src/core/module/structure.js";
export { getDocument } from "./pdf.js/src/pdf.js";
export {
  extractRange,
  extractRangeByRects,
  getModifiedSelectionRanges,
  getReversedSelectionRanges,
  getSelectionRanges,
  getSelectionRangesByPosition,
} from "./reader/src/pdf/selection.js";
