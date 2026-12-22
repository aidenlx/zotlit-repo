import { describe, expect, it } from "vitest";

import {
  parseAnnotationData,
  parseCitationData,
  parseEmbeddedCitationItems,
  parseItemUri,
} from "./zt-note-mark.ts";

function encode(payload: unknown): string {
  return encodeURIComponent(JSON.stringify(payload));
}

const LOCAL_USER = "http://zotero.org/users/local/XmplLib8/items";

describe("parseItemUri", () => {
  it.each([
    [
      "a local user library",
      `${LOCAL_USER}/XMPLITM3`,
      { libraryType: "user", groupID: null, key: "XMPLITM3" },
    ],
    [
      "a synced user library",
      "http://zotero.org/users/12345/items/ABCD1234",
      { libraryType: "user", groupID: null, key: "ABCD1234" },
    ],
    [
      "a group library",
      "http://zotero.org/groups/67890/items/WXYZ0000",
      { libraryType: "group", groupID: 67890, key: "WXYZ0000" },
    ],
  ])("resolves an item URI of %s", (_name, uri, ref) => {
    expect(parseItemUri(uri)).toEqual(ref);
  });

  it.each([
    "http://zotero.org/users/local/XmplLib8/collections/CCCC",
    "https://example.com/foo",
    "not a uri",
  ])("returns null for %s", (uri) => {
    expect(parseItemUri(uri)).toBeNull();
  });
});

describe("parseCitationData", () => {
  it("parses each cited item with the properties that it has", () => {
    const encoded = encode({
      citationItems: [
        {
          uris: [`${LOCAL_USER}/XMPLITM3`],
          locator: "3",
          label: "chapter",
          "suppress-author": true,
          prefix: "see ",
          suffix: ", note 4",
          unknownField: "ignored",
        },
        { uris: [`${LOCAL_USER}/XMPLITM2`] },
      ],
      properties: {},
    });
    expect(parseCitationData(encoded)).toEqual({
      citationItems: [
        {
          uris: [`${LOCAL_USER}/XMPLITM3`],
          ref: { libraryType: "user", groupID: null, key: "XMPLITM3" },
          locator: "3",
          label: "chapter",
          suppressAuthor: true,
          prefix: "see ",
          suffix: ", note 4",
        },
        {
          uris: [`${LOCAL_USER}/XMPLITM2`],
          ref: { libraryType: "user", groupID: null, key: "XMPLITM2" },
        },
      ],
    });
  });

  it.each([
    ["absent", null],
    ["malformed JSON", "%7Bnot json"],
    ["without cited items", encode({ properties: {} })],
  ])("returns null for a payload that is %s", (_name, encoded) => {
    expect(parseCitationData(encoded)).toBeNull();
  });
});

describe("parseEmbeddedCitationItems", () => {
  it("maps every URI of an entry to its citation key, and skips an entry with none", () => {
    const encoded = encode([
      {
        uris: [`${LOCAL_USER}/XMPLITM3`, `${LOCAL_USER}/ALT0KEY0`],
        itemData: {
          id: `${LOCAL_USER}/XMPLITM3`,
          "citation-key": "Hensher2011",
        },
      },
      {
        uris: [`${LOCAL_USER}/XMPLITM2`],
        itemData: { id: "x", type: "book" },
      },
    ]);
    expect(parseEmbeddedCitationItems(encoded)).toEqual(
      new Map([
        [`${LOCAL_USER}/XMPLITM3`, "Hensher2011"],
        [`${LOCAL_USER}/ALT0KEY0`, "Hensher2011"],
      ]),
    );
  });

  it("returns an empty map for a malformed attribute", () => {
    expect(parseEmbeddedCitationItems(encode({ not: "an array" })).size).toBe(
      0,
    );
  });
});

describe("parseAnnotationData", () => {
  it("parses a highlight annotation with its cited item", () => {
    const encoded = encode({
      attachmentURI: `${LOCAL_USER}/XMPLATC4`,
      annotationKey: "XMPLANN6",
      color: "#e56eee",
      pageLabel: "62",
      position: { pageIndex: 0, rects: [[300.25, 217.5, 428.75, 226.5]] },
      citationItem: { uris: [`${LOCAL_USER}/XMPLITM3`], locator: "62" },
    });
    expect(parseAnnotationData(encoded)).toEqual({
      annotationKey: "XMPLANN6",
      attachmentURI: `${LOCAL_USER}/XMPLATC4`,
      attachment: { libraryType: "user", groupID: null, key: "XMPLATC4" },
      color: "#e56eee",
      pageLabel: "62",
      citationItem: {
        uris: [`${LOCAL_USER}/XMPLITM3`],
        ref: { libraryType: "user", groupID: null, key: "XMPLITM3" },
        locator: "62",
      },
    });
  });

  it("returns null when required keys are missing", () => {
    expect(parseAnnotationData(encode({ color: "#ffd400" }))).toBeNull();
  });
});
