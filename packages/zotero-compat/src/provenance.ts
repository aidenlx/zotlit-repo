import type * as compat from "./index.ts";

/** A function that the package exports. */
export type Port = {
  [K in keyof typeof compat]: (typeof compat)[K] extends (
    ...args: never[]
  ) => unknown
    ? K
    : never;
}[keyof typeof compat];

/** A place in zotero/zotero at the reference commit of AGENTS.md: a path from the repository root, then `:line` or a note in parentheses. */
export type ClientPlace = string;

export interface Provenance {
  /** The client function that the export reproduces, and the rule that it takes from it. */
  readonly reproduces: string;
  /** Each place of that client function. */
  readonly client: readonly ClientPlace[];
  /** The Zotero tests that the cases of the local test come from. */
  readonly cases: readonly ClientPlace[] | "hand-derived";
  /** The local test, in src/. */
  readonly test: `${string}.test.ts`;
}

/** The provenance of each export: an update to a new Zotero version compares each port with the client places of its row. */
export const PROVENANCE = {
  fieldText: {
    reproduces:
      "the value rule of `Zotero.Item.prototype.setField` for an item field: a number becomes a string, a text is trimmed and normalised (NFC)",
    client: ["chrome/content/zotero/xpcom/data/item.js:779"],
    cases: [
      "test/tests/itemTest.js (`#setField`: an integer and 0 as a string)",
    ],
    test: "field-value.test.ts",
  },
  normalizeText: {
    reproduces:
      "the trim and NFC normalisation of a text: a creator name, a tag name and a collection name (a name is not converted from a number)",
    client: [
      "chrome/content/zotero/xpcom/data/creators.js:223",
      "chrome/content/zotero/xpcom/data/creators.js:234",
      "chrome/content/zotero/xpcom/data/tags.js:918",
      "chrome/content/zotero/xpcom/data/dataObject.js:164",
    ],
    cases: ["test/tests/tagsTest.js (a tag in NFD form)"],
    test: "field-value.test.ts",
  },
  singleLineFieldValue: {
    reproduces:
      "the line-break rule of `setField` for a field that `Zotero.ItemFields.isMultiline` does not list (`abstractNote`, `extra`, `address`)",
    client: [
      "chrome/content/zotero/xpcom/data/item.js:825",
      "chrome/content/zotero/xpcom/data/itemFields.js:401",
    ],
    cases: "hand-derived",
    test: "field-value.test.ts",
  },
  hyphenateIsbnField: {
    reproduces:
      "the ISBN rule of `Zotero.Item.prototype.setField`, with `Zotero.Utilities.Internal.hyphenateISBN` and `Zotero.Utilities.cleanISBN`",
    client: [
      "chrome/content/zotero/xpcom/data/item.js:829",
      "chrome/content/zotero/xpcom/utilities_internal.js:1540",
      "chrome/content/zotero/xpcom/utilities/utilities.js:532",
      "chrome/content/zotero/xpcom/isbn.js (the range table)",
    ],
    cases: [
      "test/tests/syncLocalTest.js",
      "test/tests/duplicatesTest.js",
      "test/tests/lookupTest.js",
      "test/tests/importExportTest.js",
      "chrome/content/zotero/xpcom/utilities/test/tests/utilitiesTest.js (`#cleanISBN()`)",
    ],
    test: "isbn.test.ts",
  },
  parseCitationDate: {
    reproduces:
      "the quoted date, EDTF and era rules of `Zotero.Utilities.Item.itemToCSLJSON`",
    client: [
      "chrome/content/zotero/xpcom/utilities/utilities_item.js:320",
      "chrome/content/zotero/xpcom/utilities/date.js (`parseEDTF`, `looksLikeEDTF`, `strToDate`, `parseEraYear`)",
    ],
    cases: "hand-derived",
    test: "multipart-date.test.ts",
  },
  parseExtraDate: {
    reproduces:
      "the quoted date and EDTF rules for Extra in `Zotero.Utilities.Item.itemToCSLJSON`",
    client: [
      "chrome/content/zotero/xpcom/utilities/utilities_item.js:386",
      "chrome/content/zotero/xpcom/utilities/date.js (`parseEDTF`)",
    ],
    cases: [
      "chrome/content/zotero/xpcom/utilities/test/tests/utilities_itemTest.js (`itemToCSLJSON`: quoted and non-EDTF dates in Extra)",
    ],
    test: "multipart-date.test.ts",
  },
  strToMultipart: {
    reproduces:
      "`Zotero.Date.strToMultipart`, with `strToDate` and the EDTF reader; the language from `Zotero.Utilities.Internal.resolveLocale` over the shipped languages, as `Zotero.Intl` calls it; the month names of `Zotero.Date.init`; the day pattern of `strToDate`",
    client: [
      "chrome/content/zotero/xpcom/utilities/date.js:902",
      "chrome/content/zotero/xpcom/utilities/date.js:272",
      "chrome/content/zotero/xpcom/utilities_internal.js:1635",
      "chrome/content/zotero/xpcom/intl.js:66",
      "chrome/content/zotero/xpcom/utilities/date.js:48",
      "chrome/content/zotero/xpcom/utilities/date.js:434",
      "chrome/locale/*/zotero/zotero.properties (`date.daySuffixes`)",
    ],
    cases: [
      "chrome/content/zotero/xpcom/utilities/test/tests/dateTest.js (`parseEDTF`, `strToMultipart`)",
      "test/tests/dateTest.js (`#strToDate()`, `#getMonths()`)",
      "test/tests/utilities_internalTest.js (`#resolveLocale()`)",
    ],
    test: "multipart-date.test.ts",
  },
  resolveZoteroLocale: {
    reproduces:
      "`Zotero.Utilities.Internal.resolveLocale` over the shipped languages (`app/assets/multilocale.txt`), as `Zotero.Intl` calls it",
    client: [
      "chrome/content/zotero/xpcom/utilities_internal.js:1635",
      "chrome/content/zotero/xpcom/intl.js:66",
      "app/assets/multilocale.txt",
    ],
    cases: ["test/tests/utilities_internalTest.js (`#resolveLocale()`)"],
    test: "multipart-date.test.ts",
  },
  cleanNoteText: {
    reproduces: "the control character rule of `Zotero.Item.prototype.setNote`",
    client: ["chrome/content/zotero/xpcom/data/item.js:2610"],
    cases: "hand-derived",
    test: "note.test.ts",
  },
  wrapNote: {
    reproduces: 'the `<div class="zotero-note znv1">` wrapper of the item save',
    client: [
      "chrome/content/zotero/xpcom/data/item.js:2132",
      "chrome/content/zotero/xpcom/data/notes.js:32",
    ],
    cases: "hand-derived",
    test: "note.test.ts",
  },
  noteToTitle: {
    reproduces:
      "`Zotero.Utilities.Item.noteToTitle`, with `Zotero.Utilities.unescapeHTML` (`textContent` of the parsed note)",
    client: [
      "chrome/content/zotero/xpcom/utilities/utilities_item.js:806",
      "chrome/content/zotero/xpcom/utilities/utilities.js:699",
    ],
    cases: [
      "chrome/content/zotero/xpcom/utilities/test/tests/utilities_itemTest.js (`#noteToTitle()`)",
    ],
    test: "note.test.ts",
  },
  annotationValue: {
    reproduces:
      "the annotation setters: a text is trimmed and normalised (NFC), and an empty text is no value",
    client: ["chrome/content/zotero/xpcom/data/item.js:4499"],
    cases: "hand-derived",
    test: "annotation.test.ts",
  },
  annotationColor: {
    reproduces:
      "the annotation colour setter and the default colour of the save (`Zotero.Annotations.DEFAULT_COLOR`)",
    client: [
      "chrome/content/zotero/xpcom/data/item.js:4499",
      "chrome/content/zotero/xpcom/data/item.js:2289",
      "chrome/content/zotero/xpcom/annotations.js:53",
    ],
    cases: ['test/tests/itemTest.js ("should assign a default color")'],
    test: "annotation.test.ts",
  },
  attachmentPath: {
    reproduces:
      "the `filename` and `path` rules of `fromJSON`, with the `storage:` prefix of `attachmentFilename`",
    client: [
      "chrome/content/zotero/xpcom/data/item.js:5793",
      "chrome/content/zotero/xpcom/data/item.js:5804",
      "chrome/content/zotero/xpcom/data/item.js:3640",
    ],
    cases: [
      'test/tests/itemTest.js ("should return a prefixed path for an imported file")',
    ],
    test: "attachment.test.ts",
  },
  attachmentLastRead: {
    reproduces:
      "the `lastRead` rule of `fromJSON` in the personal library (the importer keeps the group rule)",
    client: [
      "chrome/content/zotero/xpcom/data/item.js:5751",
      "chrome/content/zotero/xpcom/data/item.js:2216",
    ],
    cases: [
      'test/tests/itemTest.js ("should clear lastRead when absent from JSON")',
    ],
    test: "attachment.test.ts",
  },
  canonicalCharset: {
    reproduces:
      "`Zotero.CharacterSets.toCanonical`, as the `attachmentCharset` setter calls it: the WHATWG label of a character set gives its canonical name, and an unknown label no character set",
    client: [
      "chrome/content/zotero/xpcom/data/cachedTypes.js:552",
      "chrome/content/zotero/xpcom/data/cachedTypes.js:580 (the label list)",
      "chrome/content/zotero/xpcom/data/item.js:3576",
    ],
    cases: "hand-derived",
    test: "charset.test.ts",
  },
  accessDateToSql: {
    reproduces:
      "the access date rules of `Zotero.Item.prototype.fromJSON` and `setField`, with `Zotero.Date.isoToDate` and `dateToSQL(date, true)`",
    client: [
      "chrome/content/zotero/xpcom/data/item.js:5725",
      "chrome/content/zotero/xpcom/data/item.js:855",
      "chrome/content/zotero/xpcom/utilities/date.js:245",
      "chrome/content/zotero/xpcom/utilities/date.js:167",
    ],
    cases: [
      "test/tests/itemTest.js (`#setField`: ISO 8601, SQL date, unknown value)",
    ],
    test: "sql-date.test.ts",
  },
  isoToSql: {
    reproduces:
      "the `dateAdded` and `dateModified` rule of `Zotero.Item.prototype.fromJSON`, with `Zotero.Date.isoToDate` and `dateToSQL(date, true)`; then the `dateAdded` and `dateModified` setter (`setField`), which reads the value back with `sqlToDate(value, true)` (a known difference for years 0 to 99)",
    client: [
      "chrome/content/zotero/xpcom/data/item.js:5738",
      "chrome/content/zotero/xpcom/data/item.js:694",
      "chrome/content/zotero/xpcom/utilities/date.js:245",
      "chrome/content/zotero/xpcom/utilities/date.js:167",
      "chrome/content/zotero/xpcom/utilities/date.js:121",
    ],
    cases: ["test/tests/itemTest.js (`#setField`: ISO 8601)"],
    test: "sql-date.test.ts",
  },
  instantToSql: {
    reproduces:
      "`Zotero.Date.dateToSQL(date, true)`, the form of a time that the client writes",
    client: ["chrome/content/zotero/xpcom/utilities/date.js:167"],
    cases: "hand-derived",
    test: "sql-date.test.ts",
  },
} as const satisfies Record<Port, Provenance>;
