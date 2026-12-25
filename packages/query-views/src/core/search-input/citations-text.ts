import * as m from "@zotlit/plugin-messages/messages.ts";

export const needsPdfText = () =>
  m.search_citations_no_pdf_text({
    setting: m.settings_search_read_pdfs_name(),
  });

/** Why ZotLit does not read the PDFs of this computer. Null: it reads them, or this is not known yet. */
export type NoReading = "Off" | "NoReader" | null;

export const readingPdfsText = () => m.search_citations_reading_pdfs();
