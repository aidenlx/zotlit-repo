import type { Schema } from "effect";
import { SchemaAST } from "effect";
import { describe, expect, it } from "vitest";

import { noteStatusResponseSchema } from "./note-status.ts";
import { notifyEventSchema } from "./notify.ts";
import {
  SOURCE_ID_HEADER,
  SOURCE_MISMATCH_STATUS,
  sourceMismatchResponseSchema,
} from "./source-id.ts";
import {
  batchUpdateRequestSchema,
  buildBatchProtocolUrl,
  buildExploreProtocolUrl,
  buildImportAllNotesProtocolUrl,
  buildImportManyProtocolUrl,
  buildImportProtocolUrl,
  libraryViewUri,
  buildProtocolUrl,
  buildUpdateAllProtocolUrl,
  exploreProtocolQuerySchema,
  importAllNotesProtocolQuerySchema,
  importManyProtocolQuerySchema,
  importNotesRequestSchema,
  importProtocolQuerySchema,
  protocolActions,
  protocolBatchQuerySchema,
  protocolQuerySchema,
  parseShowInLibraryProtocolQuery,
  showInLibraryProtocolActionId,
  showInLibraryProtocolQuerySchema,
  updateAllProtocolQuerySchema,
} from "./url.ts";
import { PROTOCOL_VERSION } from "./version.ts";

const SOURCE = "a1b2c3d4";
const COLLECTION = "ABCD2345";

function encodedKeys(schema: Schema.Top): string[] {
  const encoded = SchemaAST.toEncoded(schema.ast);
  if (!SchemaAST.isObjects(encoded)) throw new Error("expected an object");
  return encoded.propertySignatures.map(({ name }) => String(name)).sort();
}

function notifyWireSurface(): unknown {
  return notifyEventSchema.members.map((member) => ({
    event: member.fields.event.literal,
    fields: encodedKeys(member),
  }));
}

function protocolUrlWireSurface(): unknown {
  return {
    actions: protocolActions,
    examples: protocolActions.map((action) =>
      buildProtocolUrl(action, 42, { sourceId: SOURCE }),
    ),
    params: encodedKeys(protocolQuerySchema),
  };
}

function updateManyUrlWireSurface(): unknown {
  return {
    example: buildBatchProtocolUrl([1, 2, 3], { sourceId: SOURCE }),
    params: encodedKeys(protocolBatchQuerySchema),
  };
}

function exploreUrlWireSurface(): unknown {
  return {
    example: buildExploreProtocolUrl(42, { sourceId: SOURCE }),
    params: encodedKeys(exploreProtocolQuerySchema),
  };
}

function showInLibraryUrlWireSurface(): unknown {
  return {
    example: libraryViewUri("ABCD2345", 7),
    params: encodedKeys(showInLibraryProtocolQuerySchema),
  };
}

function importNoteUrlWireSurface(): unknown {
  return {
    example: buildImportProtocolUrl(42, {
      sourceId: SOURCE,
      mode: "note",
    }),
    params: encodedKeys(importProtocolQuerySchema),
  };
}

function importNotesUrlWireSurface(): unknown {
  return {
    example: buildImportManyProtocolUrl([1, 2, 3], {
      sourceId: SOURCE,
      mode: "child",
    }),
    params: encodedKeys(importManyProtocolQuerySchema),
  };
}

function updateAllUrlWireSurface(): unknown {
  return {
    example: buildUpdateAllProtocolUrl(SOURCE, 7, COLLECTION),
    params: encodedKeys(updateAllProtocolQuerySchema),
  };
}

function importAllNotesUrlWireSurface(): unknown {
  return {
    example: buildImportAllNotesProtocolUrl(SOURCE, 7, COLLECTION),
    params: encodedKeys(importAllNotesProtocolQuerySchema),
  };
}

function sourceMismatchBodyWireSurface(): unknown {
  return {
    reason: sourceMismatchResponseSchema.fields.reason.literals,
  };
}

function literatureNotesWireSurface(): unknown {
  return {
    method: "PUT",
    sourceHeader: SOURCE_ID_HEADER,
    sourceMismatchStatus: SOURCE_MISMATCH_STATUS,
    sourceMismatchBody: sourceMismatchBodyWireSurface(),
    body: encodedKeys(batchUpdateRequestSchema),
  };
}

function noteStatusWireSurface(): unknown {
  return {
    method: "GET",
    sourceHeader: SOURCE_ID_HEADER,
    body: encodedKeys(noteStatusResponseSchema),
  };
}

function zoteroNotesWireSurface(): unknown {
  return {
    method: "PUT",
    sourceHeader: SOURCE_ID_HEADER,
    sourceMismatchStatus: SOURCE_MISMATCH_STATUS,
    sourceMismatchBody: sourceMismatchBodyWireSurface(),
    body: encodedKeys(importNotesRequestSchema),
  };
}

describe("wire format", () => {
  it("matches the protocol version snapshot", () => {
    expect({
      version: PROTOCOL_VERSION,
      notify: notifyWireSurface(),
      url: protocolUrlWireSurface(),
      exploreUrl: exploreUrlWireSurface(),
      showInLibraryUrl: showInLibraryUrlWireSurface(),
      updateAllUrl: updateAllUrlWireSurface(),
      importAllNotesUrl: importAllNotesUrlWireSurface(),
      importNoteUrl: importNoteUrlWireSurface(),
      importNotesUrl: importNotesUrlWireSurface(),
      literatureNotes: literatureNotesWireSurface(),
      noteStatus: noteStatusWireSurface(),
      zoteroNotes: zoteroNotesWireSurface(),
      updateManyUrl: updateManyUrlWireSurface(),
      // oxlint-disable-next-line vitest/no-large-snapshots -- the whole wire surface is the contract; a change bumps PROTOCOL_VERSION.
    }).toMatchInlineSnapshot(`
      {
        "exploreUrl": {
          "example": "obsidian://zotlit/explore?item=42&source-id=a1b2c3d4",
          "params": [
            "annotation",
            "item",
            "paneType",
            "source-id",
          ],
        },
        "importAllNotesUrl": {
          "example": "obsidian://zotlit/import-all-notes?source-id=a1b2c3d4&library=7&collection=ABCD2345",
          "params": [
            "collection",
            "library",
            "source-id",
          ],
        },
        "importNoteUrl": {
          "example": "obsidian://zotlit/import-note?item=42&mode=note&source-id=a1b2c3d4",
          "params": [
            "item",
            "mode",
            "source-id",
          ],
        },
        "importNotesUrl": {
          "example": "obsidian://zotlit/import-notes?items=1%2C2%2C3&mode=child&source-id=a1b2c3d4",
          "params": [
            "items",
            "mode",
            "source-id",
          ],
        },
        "literatureNotes": {
          "body": [
            "items",
            "profile",
            "scope",
          ],
          "method": "PUT",
          "sourceHeader": "X-Zotlit-Source-Id",
          "sourceMismatchBody": {
            "reason": [
              "other-database",
              "online-library",
            ],
          },
          "sourceMismatchStatus": 409,
        },
        "noteStatus": {
          "body": [
            "keys",
          ],
          "method": "GET",
          "sourceHeader": "X-Zotlit-Source-Id",
        },
        "notify": [
          {
            "event": "db/updated",
            "fields": [
              "dataPath",
              "event",
              "profilePath",
            ],
          },
          {
            "event": "reader/annot-select",
            "fields": [
              "attachmentID",
              "dataPath",
              "event",
              "itemID",
              "profilePath",
              "selected",
            ],
          },
          {
            "event": "reader/active",
            "fields": [
              "attachmentID",
              "dataPath",
              "event",
              "itemID",
              "profilePath",
              "selected",
            ],
          },
          {
            "event": "reader/inactive",
            "fields": [
              "dataPath",
              "event",
              "profilePath",
            ],
          },
        ],
        "showInLibraryUrl": {
          "example": "obsidian://zotlit/show-in-library?item-key=ABCD2345g7",
          "params": [
            "item-key",
          ],
        },
        "updateAllUrl": {
          "example": "obsidian://zotlit/update-all?source-id=a1b2c3d4&library=7&collection=ABCD2345",
          "params": [
            "collection",
            "library",
            "source-id",
          ],
        },
        "updateManyUrl": {
          "example": "obsidian://zotlit/update-many?items=1%2C2%2C3&source-id=a1b2c3d4",
          "params": [
            "items",
            "profile",
            "scope",
            "source-id",
          ],
        },
        "url": {
          "actions": [
            "open",
            "update",
          ],
          "examples": [
            "obsidian://zotlit/open?item=42&source-id=a1b2c3d4",
            "obsidian://zotlit/update?item=42&source-id=a1b2c3d4",
          ],
          "params": [
            "item",
            "paneType",
            "profile",
            "scope",
            "source-id",
          ],
        },
        "version": 9,
        "zoteroNotes": {
          "body": [
            "items",
            "mode",
          ],
          "method": "PUT",
          "sourceHeader": "X-Zotlit-Source-Id",
          "sourceMismatchBody": {
            "reason": [
              "other-database",
              "online-library",
            ],
          },
          "sourceMismatchStatus": 409,
        },
      }
    `);
  });
});

describe("show-in-library link", () => {
  it("decodes the link the template variable writes", () => {
    const url = new URL(libraryViewUri("ABCD2345", 7));
    expect(`${url.host}${url.pathname}`).toBe(showInLibraryProtocolActionId);
    expect(
      parseShowInLibraryProtocolQuery(Object.fromEntries(url.searchParams)),
    ).toEqual({ indexedKey: "ABCD2345g7" });
  });

  it("refuses a value that is not an Indexed Key", () => {
    expect(() =>
      parseShowInLibraryProtocolQuery({ "item-key": "not a key" }),
    ).toThrow();
    expect(() => parseShowInLibraryProtocolQuery({})).toThrow();
  });
});
