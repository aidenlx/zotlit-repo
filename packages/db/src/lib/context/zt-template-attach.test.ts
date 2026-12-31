import type { Attachment } from "#lib/zt-attach.ts";
import { describe, expect, it } from "vitest";

import { attachmentToTemplateData } from "./zt-template-attach.ts";

import { USER_LIBRARY_ID } from "#lib/constants.ts";

function makeAttachment(overrides: Partial<Attachment>): Attachment {
  return {
    itemID: 1,
    libraryID: USER_LIBRARY_ID,
    groupID: null,
    key: "ATCH2345",
    indexedKey: "ATCH2345",
    parentItemID: 2,
    path: null,
    contentType: null,
    linkMode: null,
    dateAdded: Temporal.Instant.from("2024-01-01T00:00:00Z"),
    dateModified: Temporal.Instant.from("2024-01-01T00:00:00Z"),
    ...overrides,
  };
}

describe("attachmentToTemplateData", () => {
  it.each([
    [
      "a stored file",
      { path: "storage:paper.pdf", linkMode: 0 },
      { filename: "paper.pdf", linkMode: "imported_file" },
    ],
    [
      "an absolute linked file",
      { path: "/Users/x/Documents/refs/book.epub", linkMode: 2 },
      { filename: "book.epub", linkMode: "linked_file" },
    ],
    [
      "a linked file below the base directory",
      { path: "attachments:sub/dir/notes.pdf", linkMode: 2 },
      { filename: "notes.pdf", linkMode: "linked_file" },
    ],
    [
      "a linked URL",
      { path: "https://example.com/a", linkMode: 3 },
      { filename: null, linkMode: "linked_url" },
    ],
    [
      "an unknown link mode",
      { path: "storage:paper.pdf", linkMode: null },
      { filename: null, linkMode: "unknown" },
    ],
  ] as const)("names the file and link mode of %s", (_name, row, expected) => {
    expect(attachmentToTemplateData(makeAttachment(row))).toMatchObject(
      expected,
    );
  });

  it("links a group library's attachment, and keeps its scoped Indexed Key", () => {
    const result = attachmentToTemplateData(
      makeAttachment({
        key: "XYZ789",
        indexedKey: "XYZ789g42",
        groupID: 42,
      }),
    );

    expect(result.indexedKey).toBe("XYZ789g42");
    expect(result.backlink).toBe("zotero://open/groups/42/items/XYZ789");
  });

  it.each([
    [
      "a stored file",
      { path: "storage:paper.pdf", linkMode: 0 },
      "[paper.pdf](obsidian://zotlit/open-in-reader?attachment-key=ATCH2345)",
    ],
    [
      "a file of a group library",
      {
        path: "storage:paper.pdf",
        linkMode: 1,
        indexedKey: "ATCH2345g42",
        groupID: 42,
      },
      "[paper.pdf](obsidian://zotlit/open-in-reader?attachment-key=ATCH2345g42)",
    ],
    [
      "a file with brackets in its name",
      { path: "storage:paper [v2].pdf", linkMode: 0 },
      "[paper (v2).pdf](obsidian://zotlit/open-in-reader?attachment-key=ATCH2345)",
    ],
    ["a linked URL", { path: "https://example.com/a", linkMode: 3 }, null],
  ] as const)("writes the reader link of %s", (_name, row, expected) => {
    const { readerLink } = attachmentToTemplateData(makeAttachment(row));
    expect(readerLink()).toBe(expected);
  });

  it("writes the reader link with the display text of the template", () => {
    const { readerLink } = attachmentToTemplateData(
      makeAttachment({ path: "storage:paper.pdf", linkMode: 0 }),
    );
    expect(readerLink("Open *PDF*")).toBe(
      "[Open *PDF*](obsidian://zotlit/open-in-reader?attachment-key=ATCH2345)",
    );
  });

  it("normalizes an empty-string contentType to null", () => {
    const result = attachmentToTemplateData(
      makeAttachment({ contentType: "" }),
    );

    expect(result.contentType).toBeNull();
  });
});
