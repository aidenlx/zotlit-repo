import { DEFAULT_READ_PAGES, PDF_READ_COMMAND } from "./contract.ts";

import { INLINE_MAX_BYTES } from "#worker/item-query/render.ts";

export const PDF_READ_SYNOPSIS = `obsidian ${PDF_READ_COMMAND} key=<indexed-key> [pages=<label|from-to>]
    [pdf-pages=<n|from-to>] [outline=<all|from-to>]`;

export const pdfReadSection = ({
  findPaper,
  codes,
}: {
  readonly findPaper: string;
  readonly codes: string;
}) => `READ THE TEXT OF A PDF

  ${PDF_READ_SYNOPSIS}

  Use it to answer a question from the paper itself. key is the indexedKey of
  a row of zotlit:query: a paper that has one PDF, a PDF (from=attachments),
  or an annotation in a PDF (from=annotations).

FROM A QUESTION TO THE PAGE
  zotlit:query search= reads titles, abstracts, notes and annotations. It does
  not read the pages of a PDF, so it finds the paper and not the page.
  1. Find the paper with search or filter, and note its indexedKey:
       ${findPaper}
  2. Look at the outline, the sections of the PDF with the page of each:
       obsidian ${PDF_READ_COMMAND} key=ART2FULL outline=all
  3. Read the pages of the section that you need:
       obsidian ${PDF_READ_COMMAND} key=PDF2LIVE pdf-pages=4-6
     A section ends where the next entry of its level or above starts.
  4. Read on with the arguments in continue.
  With no range and no outline you get the first ${DEFAULT_READ_PAGES} pages:
       obsidian ${PDF_READ_COMMAND} key=ART2FULL
  The key of an annotation gives the text of its page, or of both pages when
  it goes on at the next page:
       obsidian ${PDF_READ_COMMAND} key=ANN2HGHT

THE TWO PAGE NUMBERS
  pages takes page labels: the numbers that the paper prints, as a citation
  and the pageLabel of an annotation give them. pdf-pages counts the pages of
  the file from 1. A paper can start at page 702, so the two differ.
  Each page of the answer has both: pageLabel and pdfPage. Cite the pageLabel.
  When a page prints no number, its label comes from the pages field of the
  item or from the file. It is null when ZotLit knows none: use pdf-pages.
  A range has the form 702-705, or 702- for all pages from 702 on. A range
  that goes past the last page ends at the last page.

THE OUTLINE
  outline=all gives each entry of the outline (the bookmarks of the file) in
  reading order. An entry is
    {"level","title","pdfPage","pageLabel"}
  Level 1 is the top, and an entry of level 2 belongs to the level 1 before it.
  Both page numbers are null when the entry leads to no page of the file.
  ZotLit does not make an outline of its own. Nearly half of all PDFs have none,
  and the answer is then no-outline. An outline can also leave sections out, or
  name figures and tables. outline=1-100 gives a part of a long one.

THE ANSWER
  The answer is JSON with contractVersion, command, ok, identity, item,
  attachment, annotation (for the key of an annotation), pageLabels (the first
  and the last), pageCount, truncated, continue, and pages. Each page is
    {"pdfPage","pageLabel","text"}
  An answer to outline has outlineCount and outline in place of pages.
  continue has the arguments of the call that reads the next pages or entries,
  and is null after the last one. truncated is true when the range did not fit
  the inline limit of ${INLINE_MAX_BYTES} UTF-8 bytes; continue then reads the rest.
  A page has about 3,000 characters. An answer with 5 pages is about 24 KB,
  and can be 50 KB: a Chinese character takes 3 bytes. Ask for fewer pages when
  your own tools cut a long output.

WHAT THE TEXT IS
  ZotLit reads the text from the text layer of the PDF. The lines and the
  paragraphs are those of the page. Running heads and page numbers are left
  out, and a word that a line end divides is whole again, except a few that
  keep the hyphen: correct "collabo-rated" when you quote it.
  The parts of a page come in the order of the file. On a few pages a title
  comes after the abstract, or the right column before the left one. When a
  page starts in the middle of a sentence, look for the start of that sentence
  at the end of the same page too. Do not quote across two such parts.
  Footnotes come after the body of their page. A sentence or a word that goes
  on at the next page is thus divided by them, and is not joined.
  A table is only its lines, and an equation can lose its layout. Figures are
  not in the text. The text is empty for a page with no text, such as a
  picture, and for a page that ZotLit could not read. To see a page as printed,
  open the file: from=attachments has its path.
  The text is the copy of the researcher, under the copyright of the paper.
  ZotLit gives it only to the program that asks for it, and sends it nowhere
  else. That program can send it to its AI provider, so ask only for the pages
  that you need. Quote short passages with their page, and do not publish the
  text or send it to any other service.

DIAGNOSTICS
  A failed answer has ok false and diagnostic with code, message, and hint.
  ${codes}`;
