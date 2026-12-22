import { describe, expect, it } from "vitest";

import type { OperatingSystem } from "@zotlit/shared/platform";

import type { Attachment } from "./zt-attach.ts";
import {
  attachmentAbsPath,
  attachmentPathKey,
  normalizeAbsolutePath,
  resolveAnnotCachePath,
} from "./zt-path.ts";

import { USER_LIBRARY_ID } from "#lib/constants.ts";

function attachment(overrides: Partial<Attachment>): Attachment {
  return {
    itemID: 1,
    libraryID: USER_LIBRARY_ID,
    groupID: null,
    key: "ATTACH23",
    indexedKey: "ATTACH23",
    parentItemID: 2,
    path: null,
    contentType: null,
    linkMode: null,
    dateAdded: Temporal.Instant.from("2024-01-01T00:00:00Z"),
    dateModified: Temporal.Instant.from("2024-01-01T00:00:00Z"),
    ...overrides,
  };
}

describe("resolveAnnotCachePath", () => {
  it("resolves the cache image of an image or ink annotation, by library", () => {
    expect(
      resolveAnnotCachePath(
        { key: "ANNOT1", type: 3 },
        { groupID: null, dataDir: "/zotero" },
      ),
    ).toBe("/zotero/cache/library/ANNOT1.png");
    expect(
      resolveAnnotCachePath(
        { key: "ANNOT1", type: 4 },
        { groupID: 42, dataDir: "/zotero" },
      ),
    ).toBe("/zotero/cache/groups/42/ANNOT1.png");
  });

  it("returns null for annotation types Zotero never caches an image for", () => {
    for (const type of [1, 2, 5, 6] as const) {
      expect(
        resolveAnnotCachePath(
          { key: "ANNOT1", type },
          { groupID: null, dataDir: "/zotero" },
        ),
      ).toBeNull();
    }
  });
});

describe("attachmentAbsPath", () => {
  it("resolves embedded-image storage attachments", () => {
    expect(
      attachmentAbsPath(
        attachment({
          key: "IMGKEY23",
          path: "storage:image.png",
          linkMode: 4,
        }),
        { dataDir: "/zotero", baseAttachmentPath: null },
      ),
    ).toBe("/zotero/storage/IMGKEY23/image.png");
  });

  it("resolves to no path for a stored-file location that leaves its folder", () => {
    expect(
      attachmentAbsPath(
        attachment({ key: "IMGKEY23", path: "storage:..", linkMode: 4 }),
        { dataDir: "/zotero", baseAttachmentPath: null },
      ),
    ).toBeNull();
  });

  it("returns absolute linked-file paths verbatim", () => {
    expect(
      attachmentAbsPath(attachment({ path: "/abs/doc.pdf", linkMode: 2 }), {
        dataDir: "/zotero",
        baseAttachmentPath: "/base",
      }),
    ).toBe("/abs/doc.pdf");
  });

  it("joins base-dir linked files onto baseAttachmentPath", () => {
    expect(
      attachmentAbsPath(
        attachment({ path: "attachments:sub/doc.pdf", linkMode: 2 }),
        { dataDir: "/zotero", baseAttachmentPath: "/base" },
      ),
    ).toBe("/base/sub/doc.pdf");
  });

  it("returns null for base-dir linked files when baseAttachmentPath is unset", () => {
    expect(
      attachmentAbsPath(
        attachment({ path: "attachments:sub/doc.pdf", linkMode: 2 }),
        { dataDir: "/zotero", baseAttachmentPath: null },
      ),
    ).toBeNull();
  });

  it("returns null for linked-url and unparseable attachments", () => {
    const ctx = { dataDir: "/zotero", baseAttachmentPath: "/base" };
    expect(
      attachmentAbsPath(
        attachment({ path: "https://example.com/x.pdf", linkMode: 3 }),
        ctx,
      ),
    ).toBeNull();
    expect(
      attachmentAbsPath(attachment({ path: null, linkMode: 0 }), ctx),
    ).toBeNull();
  });
});

describe("normalizeAbsolutePath", () => {
  it.each([
    [
      "collapses a mixed separator run",
      "C:\\Users\\/me\\\\rougier-2014.pdf",
      "C:/Users/me/rougier-2014.pdf",
    ],
    [
      "resolves a parent segment",
      "/vault/attachments/../linked-files/rougier-2014.pdf",
      "/vault/linked-files/rougier-2014.pdf",
    ],
    [
      "resolves a current-directory segment",
      "/vault/./attachments/rougier-2014.pdf",
      "/vault/attachments/rougier-2014.pdf",
    ],
    [
      "drops a trailing separator run",
      "/vault/attachments\\\\",
      "/vault/attachments",
    ],
    ["keeps the separator of a root path", "/", "/"],
  ])("%s", (_name, path, expected) => {
    expect(normalizeAbsolutePath(path)).toBe(expected);
  });
});

describe("attachmentPathKey", () => {
  it.each<[OperatingSystem, string]>([
    ["darwin", "c:/vault/rougier-2014.pdf"],
    ["win32", "c:/vault/rougier-2014.pdf"],
    ["linux", "C:/Vault/Rougier-2014.PDF"],
  ])(
    "gives one key to both separators on %s, and folds case where one file answers to both casings",
    (platform, key) => {
      expect(attachmentPathKey("C:\\Vault\\Rougier-2014.PDF", platform)).toBe(
        key,
      );
    },
  );
});

describe("a path context with no local Zotero data directory", () => {
  const none = { dataDir: null, baseAttachmentPath: null };
  it("names no file for any link mode, and no annotation image", () => {
    expect(
      [
        attachment({ path: "storage:paper.pdf", linkMode: 0 }),
        attachment({ path: "/home/ada/paper.pdf", linkMode: 2 }),
        attachment({ path: "attachments:paper.pdf", linkMode: 2 }),
      ].map((a) => attachmentAbsPath(a, none)),
    ).toEqual([null, null, null]);
    expect(
      resolveAnnotCachePath(
        { key: "ANNOT234", type: "image" },
        { dataDir: null, groupID: null },
      ),
    ).toBeNull();
  });
});
