import * as m from "@zotlit/plugin-messages/messages.ts";

export const needsPdfText = () =>
  m.search_citations_no_pdf_text({
    setting: m.settings_search_read_pdfs_name(),
  });

export const readingPdfsText = () => m.search_citations_reading_pdfs();
