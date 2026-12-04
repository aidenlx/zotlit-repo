import type { PandocTextSpan } from "@zotlit/templates/pandoc-citation";

interface CitationKey extends PandocTextSpan {
  citekey: string;
}

export interface CitationSource {
  source: string;
  keys: CitationKey[];
}
