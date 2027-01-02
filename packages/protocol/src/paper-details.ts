import { Schema } from "effect";

import { INDEXED_KEY_RE } from "@zotlit/zotero-types/keys";

/**
 * The Companion serves these paths on the HTTP server of Zotero. The first one
 * gives a paper to a PDF or EPUB that has none, and the second one takes it back.
 */
export const COMPLETE_PAPER_DETAILS_PATH = "/zotlit/paper-details/complete";
export const UNDO_PAPER_DETAILS_PATH = "/zotlit/paper-details/undo";

const indexedKey = Schema.String.check(Schema.isPattern(INDEXED_KEY_RE));

export const completePaperDetailsRequestSchema = Schema.Struct({
  attachmentKey: indexedKey,
  from: Schema.Union([
    /** Zotero finds the paper from the text of the file. */
    Schema.Struct({ source: Schema.Literal("file") }),
    /** A DOI, an ISBN, or another identifier that Zotero reads in the text. */
    Schema.Struct({
      source: Schema.Literal("identifier"),
      text: Schema.NonEmptyString,
    }),
    /** A new paper with this title only. It needs no network. */
    Schema.Struct({
      source: Schema.Literal("title"),
      title: Schema.NonEmptyString,
    }),
  ]),
});

export const completePaperDetailsResponseSchema = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("done"),
    attachmentKey: indexedKey,
    filename: Schema.String,
    /** Zotero renames the file after the paper when its settings say so. */
    renamed: Schema.Boolean,
    canUndo: Schema.Boolean,
    parent: Schema.Struct({
      key: indexedKey,
      itemType: Schema.String,
      title: Schema.String,
      /** A name of one part is a `lastName` with an empty `firstName`. */
      creators: Schema.Array(
        Schema.Struct({
          firstName: Schema.String,
          lastName: Schema.String,
          creatorType: Schema.String,
        }),
      ),
      date: Schema.String,
      /** The journal, the book or the proceedings. */
      publicationTitle: Schema.String,
    }),
  }),
  Schema.Struct({
    status: Schema.Literal("failed"),
    /**
     * `no-match` for an identifier can also mean that its service, such as
     * doi.org, did not answer: Zotero gives one error for both.
     */
    reason: Schema.Literals([
      "no-match",
      "no-identifier",
      "no-text",
      "unreadable",
      "file-missing",
      "offline",
      "read-only",
      "not-in-library",
      "has-parent",
      "not-pdf-or-epub",
      "error",
    ]),
  }),
]);

export const undoPaperDetailsRequestSchema = Schema.Struct({
  attachmentKey: indexedKey,
});

export const undoPaperDetailsResponseSchema = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("undone"),
    attachmentKey: indexedKey,
    filename: Schema.String,
  }),
  Schema.Struct({
    status: Schema.Literal("refused"),
    /** The paper changed since, Zotero started again, or a day passed. */
    reason: Schema.Literals(["changed-or-expired", "error"]),
  }),
]);

export type CompletePaperDetailsRequest =
  typeof completePaperDetailsRequestSchema.Type;
export type CompletePaperDetailsResponse =
  typeof completePaperDetailsResponseSchema.Type;
export type PaperDetailsSource = CompletePaperDetailsRequest["from"];
export type UndoPaperDetailsRequest = typeof undoPaperDetailsRequestSchema.Type;
export type UndoPaperDetailsResponse =
  typeof undoPaperDetailsResponseSchema.Type;
