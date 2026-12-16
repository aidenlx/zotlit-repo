import type { ZoteroReadsClient } from "#contract/rpc.ts";
import type { UnitKind, UnitSearchAnswer } from "#contract/unit-search.ts";
import { Deferred, Effect, Fiber, Stream } from "effect";

import { parseSearch } from "@zotlit/shared/search-string";

import { MATCH_RULE_PAPERS, matchRuleSeed } from "./match-rules.ts";

const PAPERS = MATCH_RULE_PAPERS.slice(0, 6);


const ABSTRACT_FIELD = 20;
const ATTACHMENT = 3;
const ANNOTATION = 4;
const NOTE = 5;
const HIGHLIGHT = 1;

interface UnitAnnotation {
  readonly key: string;
  readonly pdf: number;
  readonly text: string;
  readonly comment: string;
}

const PDFS: readonly (readonly [itemID: number, key: string, parent: number | null, library: number])[] = [
  [101, "PDFPAPRA", 1, 1],
  [102, "PDFTRASH", 1, 1],
  [103, "PDFTPAPR", 5, 1],
  [104, "PDFSTAND", null, 1],
  [105, "PDFGRP22", 7, 2],
];

export const UNIT_ANNOTATIONS: readonly UnitAnnotation[] = [
  { key: "QCMNT222", pdf: 101, text: "", comment: "quillon notes kept" },
  { key: "QTEXT222", pdf: 101, text: "quillon notes kept", comment: "" },
  { key: "MEXACT22", pdf: 101, text: "", comment: "monri tavi sel" },
  { key: "MLNGER22", pdf: 101, text: "", comment: "monrival tavi sel" },
  { key: "RIVER222", pdf: 101, text: "towns of the river", comment: "" },
  { key: "CPPANN22", pdf: 101, text: "", comment: "C++ templates" },
  { key: "ZEPKEPT2", pdf: 101, text: "", comment: "zephyr kept" },
  { key: "ZEPTPDF2", pdf: 102, text: "", comment: "zephyr gone" },
  { key: "ZEPTPPR2", pdf: 103, text: "", comment: "zephyr gone" },
  { key: "ZEPSTAN2", pdf: 104, text: "zephyr gone", comment: "" },
  { key: "ZEPGRP22", pdf: 105, text: "", comment: "zephyr of the lab" },
  ...["KELA2222", "KELB2222", "KELC2222", "KELD2222", "KELE2222"].map((key) => ({
    key,
    pdf: 101,
    text: "",
    comment: "kel",
  })),
];

const ABSTRACTS: readonly (readonly [itemID: number, text: string])[] = [
  [2, "quillon notes kept"],
  [3, "研究方法の歴史について"],
  [4, "Harbour ledgers of river towns"],
  [5, "zephyr of a trashed paper"],
  [7, "zephyr abstract of the lab"],
];

export const UNIT_ABSTRACTS = ABSTRACTS.map(([, text]) => text);

const noteHtml = (body: string) =>
  `<div class="zotero-note znv1"><div data-schema-version="9">${body}</div></div>`;

const NOTES: readonly (readonly [itemID: number, key: string, parent: number | null, library: number, html: string])[] = [
  [301, "NOTEKEPT", 1, 1, noteHtml('<p>wharfage tolls &amp; dues <a href="https://example.org/portolan">quay</a></p><h2>Fees</h2>')],
  [302, "NOTETRSH", 1, 1, noteHtml("<p>wharfage of a trashed note</p>")],
  [303, "NOTETPPR", 5, 1, noteHtml("<p>wharfage of a trashed paper</p>")],
  [304, "NOTESTAN", null, 1, noteHtml("<p>wharfage of a standalone note</p>")],
  [305, "NOTEGRP2", 7, 2, noteHtml("<p>wharfage of the lab</p>")],
];

const ATTACHMENT_NOTE = noteHtml("<p>wharfage of an attachment</p>");

const quote = (value: string): string => `'${value.replaceAll("'", "''")}'`;

const ADDED = "'2001-01-01 00:00:00'";

export function unitLibrarySeed(): string {
  const annotations = UNIT_ANNOTATIONS.map((annotation, index) => ({
    ...annotation,
    itemID: 201 + index,
  }));
  const libraryOf = new Map(PDFS.map(([itemID, , , library]) => [itemID, library]));
  return `${matchRuleSeed(PAPERS)}
    insert into libraries (libraryID, type, version, clientVersion) values (2, 'group', 1, 1);
    insert into groups (groupID, libraryID, name, description, version)
      values (7001, 2, 'Harbour lab', '', 1);
    insert into itemTypes (itemTypeID, typeName)
      values (${ATTACHMENT}, 'attachment'), (${ANNOTATION}, 'annotation'), (${NOTE}, 'note');
    insert into fieldsCombined (fieldID, fieldName, custom)
      values (${ABSTRACT_FIELD}, 'abstractNote', 0);
    insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key) values
      (7, 1, ${ADDED}, ${ADDED}, 2, 'GRPPAPR2'),
      ${PDFS.map(([itemID, key, , library]) => `(${itemID}, ${ATTACHMENT}, ${ADDED}, ${ADDED}, ${library}, ${quote(key)})`).join(",\n      ")},
      ${annotations.map(({ itemID, key, pdf }) => `(${itemID}, ${ANNOTATION}, ${ADDED}, ${ADDED}, ${libraryOf.get(pdf)!}, ${quote(key)})`).join(",\n      ")},
      ${NOTES.map(([itemID, key, , library]) => `(${itemID}, ${NOTE}, ${ADDED}, ${ADDED}, ${library}, ${quote(key)})`).join(",\n      ")};
    insert into itemDataValues (valueID, value) values
      (9000, 'Harbour lab paper'),
      ${ABSTRACTS.map(([itemID, text]) => `(${9000 + itemID}, ${quote(text)})`).join(",\n      ")};
    insert into itemData (itemID, fieldID, valueID) values
      (7, 10, 9000),
      ${ABSTRACTS.map(([itemID]) => `(${itemID}, ${ABSTRACT_FIELD}, ${9000 + itemID})`).join(",\n      ")};
    insert into itemAttachments (itemID, parentItemID, linkMode, contentType, path) values
      ${PDFS.map(([itemID, key, parent]) => `(${itemID}, ${parent ?? "null"}, 0, 'application/pdf', 'storage:${key}.pdf')`).join(",\n      ")};
    insert into itemAnnotations (itemID, parentItemID, type, text, comment, color, sortIndex, position) values
      ${annotations.map(({ itemID, pdf, text, comment }) => `(${itemID}, ${pdf}, ${HIGHLIGHT}, ${quote(text)}, ${quote(comment)}, '#ffd400', '00000|000000|00000', '{"pageIndex":0,"rects":[[0,0,1,1]]}')`).join(",\n      ")};
    insert into itemNotes (itemID, parentItemID, note, title) values
      ${NOTES.map(([itemID, , parent, , html]) => `(${itemID}, ${parent ?? "null"}, ${quote(html)}, '')`).join(",\n      ")},
      (101, null, ${quote(ATTACHMENT_NOTE)}, '');
    insert into deletedItems (itemID) values (5), (102), (302);
  `;
}

export const UNIT_LIBRARY_ITEMS = 33;

export const MARKED_ANNOTATIONS = {
  draw: 250,
  colocated: 251,
  repeated: 252,
  twoFields: 253,
} as const;

/** Annotations of the PDF of paper 1 whose texts show the rules of the marks. */
export const MARKED_ANNOTATIONS_SEED = `
  insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key) values
    (${MARKED_ANNOTATIONS.draw}, ${ANNOTATION}, ${ADDED}, ${ADDED}, 1, 'DRAWANN2'),
    (${MARKED_ANNOTATIONS.colocated}, ${ANNOTATION}, ${ADDED}, ${ADDED}, 1, 'SELFATT2'),
    (${MARKED_ANNOTATIONS.repeated}, ${ANNOTATION}, ${ADDED}, ${ADDED}, 1, 'HISTANN2'),
    (${MARKED_ANNOTATIONS.twoFields}, ${ANNOTATION}, ${ADDED}, ${ADDED}, 1, 'TIDEANN2');
  insert into itemAnnotations (itemID, parentItemID, type, text, comment, color, pageLabel, sortIndex, position) values
    (${MARKED_ANNOTATIONS.draw}, 101, ${HIGHLIGHT}, '', 'draw the drawn lines, drawing', '#ffd400', 'xii', '00000|000000|00000', '{"pageIndex":0,"rects":[[0,0,1,1]]}'),
    (${MARKED_ANNOTATIONS.colocated}, 101, ${HIGHLIGHT}, 'self-attention heads', '', '#ffd400', null, '00000|000000|00000', '{"pageIndex":0,"rects":[[0,0,1,1]]}'),
    (${MARKED_ANNOTATIONS.repeated}, 101, ${HIGHLIGHT}, '', '歴史歴史', '#ffd400', null, '00000|000000|00000', '{"pageIndex":0,"rects":[[0,0,1,1]]}'),
    (${MARKED_ANNOTATIONS.twoFields}, 101, ${HIGHLIGHT}, 'harbour charts', 'tidal notes', '#ffd400', null, '00000|000000|00000', '{"pageIndex":0,"rects":[[0,0,1,1]]}');`;

export interface UnitQuery {
  readonly libraryIDs?: readonly number[];
  readonly limit?: number;
  readonly kinds?: readonly UnitKind[];
}

export type UnitRequest = Parameters<ZoteroReadsClient["SearchUnits"]>[0];

export const unitRequest = (
  query: string,
  { libraryIDs = [1], limit = 50, kinds }: UnitQuery = {},
): UnitRequest => ({
  terms: parseSearch(query, []).terms,
  libraryIDs,
  limit,
  ...(kinds && { kinds }),
});

export const unitKeys = (answer: UnitSearchAnswer) =>
  answer.hits.map((hit) => hit.key);

export const unitsBuilt = (reads: ZoteroReadsClient) =>
  Effect.gen(function* () {
    for (;;) {
      const subscribed = yield* Deferred.make<void>();
      const changed = yield* reads.Changes().pipe(
        Stream.tap(() => Deferred.succeed(subscribed, undefined)),
        Stream.drop(1),
        Stream.runHead,
        Effect.forkChild({ startImmediately: true }),
      );
      yield* Deferred.await(subscribed);
      const answer = yield* Effect.result(reads.SearchUnits(unitRequest("")));
      if (answer._tag === "Success" && answer.success.state._tag === "Ready")
        return yield* Fiber.interrupt(changed);
      yield* Fiber.join(changed);
    }
  });
