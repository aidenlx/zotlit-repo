import type {
  LibraryFacts,
  LibraryState,
  MarkFacts,
  MarkState,
  PdfSummary,
} from "./model.ts";

const notBuilt = (): never => {
  throw new Error("Not built yet");
};

export const markStateOf = (_facts: MarkFacts): MarkState => notBuilt();

export const libraryStateOf = (_facts: LibraryFacts): LibraryState =>
  notBuilt();

export const summaryOf = (
  _marks: readonly { readonly key: string; readonly state: MarkState }[],
  _library: LibraryState,
): PdfSummary => notBuilt();
