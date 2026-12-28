# @zotlit/pdf-structure

Zotero's PDF text structure, ported and pinned, so an Annotation created in
Obsidian carries the Sort Index and Page Label Zotero's own reader would write.

Only Zotero's reader computes those two values; the backend stores whatever the
Local API receives. The Sort Index's middle field is an **index** into the
page's Structured Characters, so it depends on Zotero's own glyph extraction,
dedupe and line grouping — which is why this package carries a copy of the
upstream modules rather than an equivalent of its own.

## What is inside

| Module                  | What it owns                                                                                                                                                                                                                                                                |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/vendor/`           | The pinned port: `structure.js`, `page-label.js`, `util.js` from `zotero/pdf.js`, and `native-text-selection-map.js` from `zotero/reader`, copied verbatim under a provenance header.                                                                                       |
| `src/chars.ts`          | The character shapes the port consumes and produces, and `structureChars`, the line grouping over one page.                                                                                                                                                                 |
| `src/sort-index.ts`     | The reader's `getSortIndex`, its rectangle choice, and the `PPPPP\|OOOOOO\|TTTTT` format.                                                                                                                                                                                   |
| `src/text-selection.ts` | The reader's text selection: a DOM selection mapped onto Structured Characters (by its text, else by the gesture's ends), the line rectangles and text a highlight or an underline stores, and a stored range with one end dragged to a point or stepped from the keyboard. |
| `src/columns.ts`        | The lines and the columns of a page: a column is a rectangle of lines that holds no line of another column.                                                                                                                                                                 |
| `src/pointing.ts`       | The character and the word under a finger, and the brackets that close after a range of words. Beside the text, the finger chooses the line by its height, then the character along it.                                                                                     |
| `src/page-label.ts`     | The printed-page heuristic, plus the reader's alignment to the previous Annotation.                                                                                                                                                                                         |
| `src/session.ts`        | `PdfTextStructure` — one per Reader Session, memoizing Structured Characters per page.                                                                                                                                                                                      |
| `src/record/`           | The page-structure record: its extractor over a pdf.js document, exported as `@zotlit/pdf-structure/record`. The record type and the codec of its stored form are in `@zotlit/db/pdf-record`.                                                                               |
| `src/anchor/`           | The PDF Anchor Resolver: the text of a link, with the text around it, to its place in the open file, and the sentence of that place.                                                                                                                                        |
| `scripts/`              | `extract-record`, which writes the records of PDF files from Node.js, and `anchor-corpus`, which checks the resolver on real PDFs.                                                                                                                                          |
| `oracle/`               | The golden oracle: Zotero's own modules, run from a local checkout in Node.                                                                                                                                                                                                 |

## Using it

```ts
const structure = new PdfTextStructure(source);
// After the document loads, from idle time:
void structure.pageLabels();
// At creation:
const sortIndex = await structure.sortIndex(position);
const pageLabel = await structure.pageLabel(position.pageIndex, previous);
// From a text selection, read off the pages' text layers, with the gesture's
// ends for when the text layer's text and the characters disagree. `visible`
// says where the native selection must move to show what is saved:
const placed = await structure.placeText({ text, pages, pointer });
// From a highlight's end handle, dragged to a page point:
const adjusted = await structure.adjustRange({ position, end: "end", point });
// Or its start stepped one character back from the keyboard:
const stepped = await structure.adjustRange({ position, end: "start", step: "left" });
// The text rotation under a range's end, while drawing its handle; `null`
// until `structure.page(pageIndex)` has structured that page:
const rotation = structure.textRotation(pageIndex, rect);
```

`source` is a `PdfPageSource` the host builds over the pdf.js-zotlit document
of the ZotLit PDF Reader. Its `getChars` gives the fork's per-glyph records,
which are already in Zotero's shape, so `PdfTextStructure` groups them as they
come. `getChars` returns new objects on each call, because the line grouping
writes through the characters. `structureChars` is the same step for one page.

## The place of an anchor

`passageAnchor` of `@zotlit/shared/passage` writes each link to a passage. A maker
gives it the text of one page, or of two with the place of the break, and the MD5
of the file; it chooses the quote, the text around it and the hint.
`PdfAnchorResolver.anchorOf` calls it for a place in the open file.

`PdfAnchorResolver` finds the text of a `DurableAnchor` of `@zotlit/shared/anchor`
in the open file, and answers one of four things:

| Answer         | When                                                                                                                                                                          |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `exact`        | The text as it was, on the page of the hint                                                                                                                                   |
| `relocated`    | The text on another page, in the other Chinese script, or with a small change that the text around it confirms. In another file, also the same text with other text around it |
| `ambiguous`    | Two or more places that the text around them does not tell apart                                                                                                              |
| `unresolvable` | No place, with the reason: the page has no text, its characters have no Unicode, it cannot be read, or the text is not there                                                  |

It never takes another number, sign or voicing of a kana for the text. A hint
with the MD5 of the open file, or with none, opens its page and the three on each
side of it, and each page when the text is not there. A hint with another MD5
opens each page, and so does a hint with an MD5 when that of the open file is not
known. The resolver keeps the text of the pages that it read and drops their
characters.

`sentencesAround` widens a place to its sentences on the open page, with the
sentence rule of `@zotlit/shared/sentence`, which the citing sentences have too, and
the row rule of `@zotlit/db/pdf-text/printed-rows`, which the stored text has too. So a
link can quote a part of a sentence, and the Reader marks the whole sentence.

`anchor-corpus` resolves anchors into a folder of real PDFs, which are not in
this repository, and compares each answer with the lines and boxes of the page
record. It ends with code 1 when a bar is not reached. Run it after a change of
`src/anchor/` or `@zotlit/shared/text-norm`:

```sh
pnpm --filter @zotlit/pdf-structure anchor-corpus /path/to/pdfs
pnpm --filter @zotlit/pdf-structure anchor-corpus /path/to/pdfs --perf --jobs 1
```

## The page-structure record

One record tells what a PDF file says about its pages: the lines with their
fonts and places, the links, and the tags and the outline of the file. It has facts only. Nothing in it says that a line is a heading, and no
line is left out. The ZotLit plugin and the training of a model read the same
record, which one extractor makes.

```sh
pnpm --filter @zotlit/pdf-structure extract-record --help
pnpm --filter @zotlit/pdf-structure extract-record --list pdfs.txt --out records --gzip --jobs 6
```

The command writes one JSON file for each PDF, in UTF-8. The same PDF gives the
same bytes on Node.js. Each file holds the record and `contentHash`, the MD5 of
the PDF file in lower-case hex, which the record itself does not keep. A program that reads the files checks `version` first:
it changes with each change of the fields or of their values.

The rules for all fields:

- A **page number** or an **index** starts at 0.
- A **length** is in points of the user space of the page, 1/72 inch when
  `userUnit` is 1. The y axis goes up. The origin is that of the PDF file, so
  the corner of a page is `view[0], view[1]`, which can differ from 0, 0.
  `rotate` is not applied.
- A **box** is `[left, bottom, right, top]`.
- A text of a line and a title of the outline have the Unicode form NFC.

### Document

| Field            | Value                                                                                                                                                                         |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `version`        | `RECORD_VERSION` of the code that made the record.                                                                                                                            |
| `tagged`         | `true` when the file says that it is a tagged PDF. A file can have tags and not say so.                                                                                       |
| `pageLabels`     | The page labels that the file gives, one text for each page. `null` when it gives none.                                                                                       |
| `detectedLabels` | One label for each page, which Zotero's reader makes from the page numbers that it finds on the pages. `"-"` before page 1. `null` when it finds none, or takes `pageLabels`. |
| `fonts`          | The fonts that a line names, in the order of their first line.                                                                                                                |
| `outline`        | All entries of the outline (bookmarks) in reading order, each parent before its children. Empty when there are none.                                                          |
| `pages`          | One entry for each page of the file.                                                                                                                                          |

A **font** has `name` (as in the PDF file, with a subset prefix such as
`ABCDEF+`), `family` (the name with no prefix, style or producer suffix, for a
comparison of two fonts), `bold` and `italic`.

An **outline entry** has `title`, `parent` (the index of its parent in
`outline`, or `null` at the top level) and `target`. `target` is `null` when the
entry leads to no place in this file.

A **target** has `page`, `x` and `y`. `x` or `y` is `null` when the file gives
no such coordinate, for example for a target that fits the whole page.

### Page

`status` is `"read"` or `"failed"`. A failed page has no other field.

| Field      | Value                                                                                                                                                                                                                                                                                                   |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `view`     | The visible box of the page.                                                                                                                                                                                                                                                                            |
| `rotate`   | The clockwise turn of the page on the screen: 0, 90, 180 or 270 degrees.                                                                                                                                                                                                                                |
| `userUnit` | The size of one point of this page, in 1/72 inch. Nearly always 1.                                                                                                                                                                                                                                      |
| `quality`  | `chars`: the number of characters, without spaces. `invisible`: those of the text rendering modes 3 and 7, such as the text layer of a scan. `noUnicode`: those with no usable Unicode value (U+FFFD, private use or control), without the bullets and pictures of a symbol font.                       |
| `lines`    | The lines in the reading order of Zotero's reader. The ID of a line is its page and its index here.                                                                                                                                                                                                     |
| `tags`     | The tags of the page that have one of the roles below. Empty when there are none.                                                                                                                                                                                                                       |
| `links`    | The links to a place in the same file, such as from a citation to its reference, each with a `box` and a `target`. Empty when there are none, and `null` when the links of the page cannot be read.                                                                                                     |
| `dois`     | The web links to a DOI, one entry for each DOI: `doi` in lower case with no resolver, query or percent codes, and `rects` with the box of each of its links, rounded to 1 point. The boxes keep the order of the file. Empty when there are none, and `null` when the links of the page cannot be read. |

### Line

| Field           | Value                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `text`          | The text, with single spaces between words.                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `hyphenDropped` | `true` when a hyphen at the end of the line is not in `text`, because it divides a word.                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `endsParagraph` | `true` when Zotero's reader ends a paragraph after the line.                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `clipped`       | `true` when the page does not show the line: each character is outside the part of `view` that the clipping path leaves. A figure can hold the text of a whole page in this way. Covered text, and text of rendering mode 3 or 7, is not `clipped`.                                                                                                                                                                                                                                                                  |
| `box`           | The box around the characters, to 0.1 point.                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `font`          | The index in `fonts` of the font of most characters.                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `fontSize`      | The median font size of the characters, to 0.1 point.                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `rotation`      | The turn of the text in the page: 0, 90, 180 or 270 degrees.                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `baseline`      | The median baseline, to 0.1 point. It is a y value, or an x value for a `rotation` of 90 or 270.                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `raised`        | The characters above the baseline of the line, such as the 14 of a citation, the 2 of a square or a footnote mark. One entry for each run of one font size and one height: `span` is `[start, end]` for `text.slice(start, end)`, `fontSize` is its size, and `rise` is the height of its baseline above `baseline`, both to 0.1 point. The record does not say what a run means. A height of up to 0.1 of the font size of the line does not count. Absent when the line has none, or when its `rotation` is not 0. |

### Tag

`role` is one of `H`, `H1` to `H6`, `Title`, `Caption`, `Table`, `Figure`,
`BibEntry`, `Reference`, `Note`, `L`, `LI`, `Lbl` and `LBody`, after the role map
of the file. A list (`L`) can be any list, not only a list of references. `parent` is the index in `tags` of the nearest
tag above it, or `null`. `lines` has the index of each line with a character of
this tag, also when the character is in a tag below it.

### Stored form

`encodeRecord` of `@zotlit/db/pdf-record` gives the texts that the plugin stores: the first one has the
document fields, and each next one has 32 pages. `partOfPage` gives the text and
the place of a page, so a search decodes only the pages that it needs. A program
outside of the plugin reads the JSON files of the command, not this form.

## Parity

`src/parity.test.ts` runs Zotero's pinned modules in Node over the Fixture PDFs
and compares the Page Labels and the text ranges, then reproduces the Sort
Index strings Zotero itself wrote into the Fixture. It needs
a Zotero checkout; it skips with an explanation when there is none. See
[`AGENTS.md`](./AGENTS.md).
