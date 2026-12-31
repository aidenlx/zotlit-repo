import type { Schema } from "effect";
import { SchemaAST } from "effect";
import { describe, expect, it } from "vitest";

import {
  SOURCE_MISMATCH_STATUS,
  sourceMismatchResponseSchema,
} from "./source-id.ts";
import {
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
  importProtocolQuerySchema,
  openInReaderProtocolActionId,
  openInReaderProtocolQuerySchema,
  protocolActions,
  publicLinks,
  readerUri,
  protocolBatchQuerySchema,
  protocolQuerySchema,
  parseShowInLibraryProtocolQuery,
  showInLibraryProtocolActionId,
  showInLibraryProtocolQuerySchema,
  updateAllProtocolQuerySchema,
} from "./url.ts";

const SOURCE = "a1b2c3d4";
const COLLECTION = "ABCD2345";

function encodedKeys(schema: Schema.Top): string[] {
  const encoded = SchemaAST.toEncoded(schema.ast);
  if (!SchemaAST.isObjects(encoded)) throw new Error("expected an object");
  return encoded.propertySignatures.map(({ name }) => String(name)).sort();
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

function openInReaderUrlWireSurface(): unknown {
  return {
    example: readerUri("ABCD2345", 7),
    params: encodedKeys(openInReaderProtocolQuerySchema),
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

function sourceMismatchWireSurface(): unknown {
  return {
    status: SOURCE_MISMATCH_STATUS,
    reason: sourceMismatchResponseSchema.fields.reason.literals,
  };
}

describe("wire format", () => {
  it("matches the snapshot of the links and the source mismatch answer", () => {
    expect({
      url: protocolUrlWireSurface(),
      exploreUrl: exploreUrlWireSurface(),
      showInLibraryUrl: showInLibraryUrlWireSurface(),
      openInReaderUrl: openInReaderUrlWireSurface(),
      updateAllUrl: updateAllUrlWireSurface(),
      importAllNotesUrl: importAllNotesUrlWireSurface(),
      importNoteUrl: importNoteUrlWireSurface(),
      importNotesUrl: importNotesUrlWireSurface(),
      sourceMismatch: sourceMismatchWireSurface(),
      updateManyUrl: updateManyUrlWireSurface(),
      // oxlint-disable-next-line vitest/no-large-snapshots -- the whole link surface is the contract.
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
        "openInReaderUrl": {
          "example": "obsidian://zotlit/open-in-reader?attachment-key=ABCD2345g7",
          "params": [
            "attachment-key",
          ],
        },
        "showInLibraryUrl": {
          "example": "obsidian://zotlit/show-in-library?item-key=ABCD2345g7",
          "params": [
            "item-key",
          ],
        },
        "sourceMismatch": {
          "reason": [
            "other-database",
            "online-library",
          ],
          "status": 409,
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
      }
    `);
  });
});

describe("open-in-reader link", () => {
  it.each([
    ["my library", null, "ABCD2345"],
    ["a group", 7, "ABCD2345g7"],
  ] as const)(
    "names an attachment of %s by the key that the action reads back",
    (_library, groupID, indexedKey) => {
      const url = new URL(readerUri("ABCD2345", groupID));
      expect(`${url.host}${url.pathname}`).toBe(openInReaderProtocolActionId);
      expect(
        publicLinks.openInReader.query(Object.fromEntries(url.searchParams)),
      ).toEqual({ indexedKey });
    },
  );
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
