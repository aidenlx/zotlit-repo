import type { Host } from "#worker/item-query/advice.ts";

import { DEFAULT_READ_PAGES, PDF_READ_COMMAND } from "./contract.ts";

import { INLINE_MAX_BYTES } from "#worker/item-query/render.ts";

export const PDF_READ_SYNOPSIS = `obsidian ${PDF_READ_COMMAND} key=<indexed-key> [pages=<label|from-to>]
    [pdf-pages=<n|from-to>] [outline=<all|from-to>]`;

export const pdfReadSection = (
  host: Host,
  { findPaper, codes }: { readonly findPaper: string; readonly codes: string },
) => `READ THE TEXT OF A PDF

  ${PDF_READ_SYNOPSIS}

  Use it to answer a question from the paper itself. key is the indexedKey of
  a row of zotlit:query: a paper that has one PDF, a PDF (from=attachments),
  or an annotation in a PDF (from=annotations).

FROM A QUESTION TO THE PAGE
  When you know words of the passage, zotlit:query search=<words> search-in=page
  gives the page. PDF PAGES in the guide topic search tells how. With no
  search-in, a search reads titles, abstracts, notes and annotations, and
  finds the paper but not the page:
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
  outline=all gives each entry of the outline in reading order. An entry is
    {"level","title","pdfPage","pageLabel"}
  Level 1 is the top, and an entry of level 2 belongs to the level 1 before it.
  Both page numbers are null when the entry leads to no page of the file.
${
  host.plugin
    ? `  outlineSource tells where the outline comes from:
    native     the bookmarks that the file holds. They can leave sections out,
               or name figures and tables.
    generated  the file has no bookmarks, so ZotLit finds the headings on its
               pages. It can miss a section, or take another line for a heading:
               look at the page before you say that a section is not there.
  When ZotLit cannot make an outline either, the answer is no-outline.`
    : `  The entries are the bookmarks that the file holds. They can leave sections
  out, or name figures and tables. When the file has none, the answer is
  no-outline.`
}
  outline=1-100 gives a part of a long outline.

THE ANSWER
  The answer is JSON with contractVersion, command, ok, identity, item,
  attachment, annotation (for the key of an annotation), pageLabels (the first
  and the last), pageCount, truncated, continue, and pages. Each page is
    {"pdfPage","pageLabel","quality","blocks"}
  Each block is one paragraph, title, note or line of a table:
    {"text","link"}
  A block has "continuesEarlierPage":true when it is the rest of a paragraph
  that starts on an earlier page. A page has "continuesEarlierBlock":true when
  the block of an earlier page, where the paragraph starts, has that rest
  instead. When such a page has no blocks, that block has all its text.
  An answer to outline has outlineSource, outlineCount and outline in place of
  pages.
  continue has the arguments of the call that reads the next pages or entries,
  and is null after the last one. truncated is true when the range did not fit
  the inline limit of ${INLINE_MAX_BYTES} UTF-8 bytes; continue then reads the rest.
  A range of pages in continue ends with ,unread: it leaves out the rest of a
  paragraph that the answer before it gave, so that you get each text once.
  Take ,unread out when you do not have the page before the range.
  A page has about 3,000 characters. With the links, an answer with 5 pages is
  about 35 KB, and can be 80 KB: a Chinese character takes 3 bytes. Ask for
  fewer pages when your own tools cut a long answer.

CAN YOU TRUST A PAGE
  quality tells if the text of the page is what the page prints:
    read             Yes.
    scanned-no-text  The page has no blocks, because it has no text other than a
                     running head or a page number: it is a scan, a picture or
                     an empty page. ZotLit does not read text in images.
    broken-cmap      A font of the PDF gives wrong characters, so words and
                     numbers of the text can be wrong, and a search can miss
                     them. Do not quote it before you or the researcher compare
                     it with the page. OCR on the file can help: tell the
                     researcher.
    failed           ZotLit could not read the page, and it has no blocks.
  Tell the researcher which pages you could not read or trust. Do not answer
  for them from other pages.${
    host.plugin
      ? ` To see a page as printed, open the file:
  attachment.url is its address.

LINK A QUOTE TO ITS PASSAGE
  Give a link with each passage that you quote. Join attachment.url and the link
  of the block that has the passage, with nothing between them, and change no
  character. The researcher sees only the label: write the pageLabel and the
  first words of your quote, about 40 characters or 20 Chinese characters, with
  ( and ) for [ and ]:
    [p. 705 · Visual attention is…](file:///Users/.../exact.pdf#page=4&exact=Visual+attention+...)
  In an Obsidian note, a click on it opens ZotLit Reader at the start of that
  block and highlights its first words. attachment.url is null when ZotLit does
  not know where the file is: give the page label without a link.`
      : `

CITE A PASSAGE
  Give the paper and the pageLabel with each passage that you quote.
  attachment.url is null, because ZotLit Cloud does not have the file. The link
  of a block is the place of the passage in the file, and opens nothing alone.`
  }

WHAT THE TEXT IS
  ZotLit reads the text from the text layer of the PDF. The lines and the
  blocks are those of the page. Running heads and page numbers are left
  out, and a word that a line end divides is whole again, except a few that
  keep the hyphen: correct "collabo-rated" when you quote it.
  The parts of a page come in the order of the file. On a few pages a title
  comes after the abstract, or the right column before the left one. When a
  page starts in the middle of a sentence, look for the start of that sentence
  at the end of the same page too. Do not quote across two such parts.
  A paragraph that goes on at the next page is one block, on the page where it
  starts, and its link has end-page. The blocks of the next page start after
  it. Footnotes and captions at the page end are blocks of their own after it.
  When your range starts at the next page, the rest of that paragraph is a
  block near its start, with continuesEarlierPage: read the page before too
  when you need the whole paragraph.
  A few paragraphs stay divided at a page end. A few blocks with end-page hold
  two texts, such as a paragraph and then the title of the next page. ZotLit
  does not mark them: quote words from both sides of the page end only when
  the sentence goes on there.
  A table is only its lines, and an equation can lose its layout. Figures are
  not in the text.
  The text is the copy of the researcher, under the copyright of the paper.
  ZotLit gives it only to the program that asks for it${host.plugin ? ", and sends it nowhere\n  else" : ""}. That program can send it to its AI provider, so ask only for the pages
  that you need. Quote short passages with their page, and do not publish the
  text or send it to any other service.

DIAGNOSTICS
  A failed answer has ok false and diagnostic with code, message, and hint.
  ${codes}`;
