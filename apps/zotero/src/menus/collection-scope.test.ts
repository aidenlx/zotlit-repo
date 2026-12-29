import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { contextScope as scopeIn } from "./collection-scope.ts";

import { Library, layerLibrary } from "#kit/library.ts";

type LibraryMenuContext = _ZoteroTypes.MenuManager.LibraryMenuContext;

const library = Effect.runSync(
  Effect.provide(Effect.service(Library), layerLibrary),
);
const contextScope = (context: LibraryMenuContext) => scopeIn(library, context);

const USER_LIBRARY_ID = 1;
const GROUP_LIBRARY_ID = 7;

const groupIDOf = (libraryID: number): number => libraryID + 100;

interface RowShape {
  kind: "collection" | "group" | "library" | "search";
  libraryID?: number;
  key?: string;
}

function row({
  kind,
  libraryID = USER_LIBRARY_ID,
  key = "COLLKEY1",
}: RowShape): Zotero.CollectionTreeRow {
  return {
    isCollection: () => kind === "collection",
    isGroup: () => kind === "group",
    isLibrary: () => kind === "library" || kind === "group",
    ref: { libraryID, key },
  } satisfies Partial<Zotero.CollectionTreeRow>;
}

function zotero9Context(
  collectionTreeRow: Zotero.CollectionTreeRow | undefined,
): LibraryMenuContext {
  return {
    collectionTreeRow: collectionTreeRow,
  } satisfies Partial<LibraryMenuContext> as LibraryMenuContext;
}

function zotero10Context(
  collectionTreeRows: Zotero.CollectionTreeRow[],
): LibraryMenuContext {
  return {
    get collectionTreeRow(): _ZoteroTypes.CollectionTree | undefined {
      throw new Error(
        "collectionTreeRow was removed -- use collectionTreeRows",
      );
    },
    collectionTreeRows,
  } satisfies Partial<LibraryMenuContext> as LibraryMenuContext;
}

beforeEach(() => {
  (globalThis as { Zotero?: unknown }).Zotero = {
    Libraries: { userLibraryID: USER_LIBRARY_ID },
    Groups: { getGroupIDFromLibraryID: groupIDOf },
  };
});

afterEach(() => {
  delete (globalThis as { Zotero?: unknown }).Zotero;
});

describe("contextScope", () => {
  describe("Zotero 9 context shape", () => {
    it("scopes a collection row to its key in the personal library", () => {
      expect(contextScope(zotero9Context(row({ kind: "collection" })))).toEqual(
        { groupID: 0, collectionKey: "COLLKEY1" },
      );
    });

    it("scopes a library row to the personal library", () => {
      expect(contextScope(zotero9Context(row({ kind: "library" })))).toEqual({
        groupID: 0,
      });
    });

    it("declines a row-less context", () => {
      expect(contextScope(zotero9Context(undefined))).toBeNull();
    });
  });

  describe("Zotero 10 context shape", () => {
    it("scopes the sole selected collection row without reading the singular", () => {
      expect(
        contextScope(zotero10Context([row({ kind: "collection" })])),
      ).toEqual({ groupID: 0, collectionKey: "COLLKEY1" });
    });

    it("declines a multi-row selection", () => {
      expect(
        contextScope(
          zotero10Context([
            row({ kind: "collection", key: "COLLKEY1" }),
            row({ kind: "collection", key: "COLLKEY2" }),
          ]),
        ),
      ).toBeNull();
    });

    it("declines an empty selection", () => {
      expect(contextScope(zotero10Context([]))).toBeNull();
    });
  });

  describe("row kinds", () => {
    it("scopes a group row to its group id and no collection", () => {
      expect(
        contextScope(
          zotero10Context([
            row({ kind: "group", libraryID: GROUP_LIBRARY_ID }),
          ]),
        ),
      ).toEqual({ groupID: groupIDOf(GROUP_LIBRARY_ID) });
    });

    it("scopes a collection inside a group to that group", () => {
      expect(
        contextScope(
          zotero10Context([
            row({ kind: "collection", libraryID: GROUP_LIBRARY_ID }),
          ]),
        ),
      ).toEqual({
        groupID: groupIDOf(GROUP_LIBRARY_ID),
        collectionKey: "COLLKEY1",
      });
    });

    it("declines a saved-search row", () => {
      expect(
        contextScope(zotero10Context([row({ kind: "search" })])),
      ).toBeNull();
    });
  });
});
