/** Left, bottom, right and top, in points of the user space of the page. */
export type Rect = readonly [number, number, number, number];

/**
 * Raise it with each change of the fields, of their values or of the stored
 * form in `codec.ts`, also between two releases. The plugin then reads each PDF
 * again.
 */
export const RECORD_VERSION = 5;

/** A place in the document. `x` and `y` are null when the PDF names only the page. */
export interface PageTarget {
  readonly page: number;
  readonly x: number | null;
  readonly y: number | null;
}

export interface FontFacts {
  /** As in the PDF file, with the subset prefix. */
  readonly name: string;
  readonly family: string;
  readonly bold: boolean;
  readonly italic: boolean;
}

export interface OutlineEntry {
  readonly title: string;
  /** The index of the parent entry. */
  readonly parent: number | null;
  readonly target: PageTarget | null;
}

/** Characters above the baseline of their line, all of one font size and one height, such as the 14 of a citation. */
export interface RaisedRun {
  /** For `text.slice(start, end)`. */
  readonly span: readonly [start: number, end: number];
  readonly fontSize: number;
  /** From the baseline of the line to that of the characters. */
  readonly rise: number;
}

/** The ID of a line is its page index and its index in the page. */
export interface LineFacts {
  readonly text: string;
  /** The line ends with a hyphen that is not in the text. */
  readonly hyphenDropped: boolean;
  readonly endsParagraph: boolean;
  readonly clipped: boolean;
  readonly box: Rect;
  /** An index in the fonts of the document. */
  readonly font: number;
  readonly fontSize: number;
  readonly rotation: number;
  /** A y value; for a rotation of 90 or 270, an x value. */
  readonly baseline: number;
  /** Absent when there are none, or when `rotation` is not 0. */
  readonly raised?: readonly RaisedRun[];
}

export const TAG_ROLES = [
  "H",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "Title",
  "Caption",
  "Table",
  "Figure",
  "BibEntry",
  "Reference",
  "Note",
  "L",
  "LI",
  "Lbl",
  "LBody",
] as const;

export type TagRole = (typeof TAG_ROLES)[number];

export interface TagFacts {
  readonly role: TagRole;
  /** The index of the nearest parent among the tags of the page. */
  readonly parent: number | null;
  /** Each line that has a character of the tag or of a tag below it. */
  readonly lines: readonly number[];
}

export interface PageLink {
  readonly box: Rect;
  readonly target: PageTarget;
}

/** The links of one page that go to one DOI on the web. */
export interface DoiLinks {
  /** In lower case, with no resolver, no query and no percent codes. */
  readonly doi: string;
  /** One box for each link, in whole points. A link over a line end often has two. */
  readonly rects: readonly Rect[];
}

/** Counts that tell a scan, and a text layer that is not usable, from a page of text. */
export interface TextQuality {
  readonly chars: number;
  /** The characters of text rendering mode 3 or 7. */
  readonly invisible: number;
  /** The characters with no usable Unicode value. */
  readonly noUnicode: number;
}

export interface ReadPage {
  readonly status: "read";
  readonly view: Rect;
  readonly rotate: number;
  readonly userUnit: number;
  readonly quality: TextQuality;
  readonly lines: readonly LineFacts[];
  readonly tags: readonly TagFacts[];
  /** The links into the same document, or null when the links cannot be read. */
  readonly links: readonly PageLink[] | null;
  /** The web links to a DOI, one entry for each DOI, or null when the links cannot be read. */
  readonly dois: readonly DoiLinks[] | null;
}

export type PageFacts = ReadPage | { readonly status: "failed" };

export interface DocumentFacts {
  readonly version: number;
  /** The MD5 of the file, in hex. */
  readonly contentHash: string;
  readonly tagged: boolean;
  /** The labels that the PDF file gives, one for each page. */
  readonly pageLabels: readonly string[] | null;
  /** The labels that Zotero's reader makes from the page numbers that it finds on the pages, one for each page. Null when it finds none, or takes `pageLabels`. */
  readonly detectedLabels: readonly string[] | null;
  readonly fonts: readonly FontFacts[];
  readonly outline: readonly OutlineEntry[];
}

/** What one PDF file says about its pages. No line is judged or left out. */
export interface PageStructureRecord extends DocumentFacts {
  readonly pages: readonly PageFacts[];
}
