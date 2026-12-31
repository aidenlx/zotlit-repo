import { describe, expect, it, vi } from "vitest";

import type { Attachment, NoteSource } from "@zotlit/db";
import { buildNoteContextFromSource, USER_LIBRARY_ID } from "@zotlit/db";
import type { AttachmentPathContext } from "@zotlit/db/path";
import type {
  AttachmentSource,
  SourceOrigin,
} from "@zotlit/plugin-services/obsidian/attachment-import/tag.ts";
import { TemplateFacade } from "@zotlit/templates/facade";

import {
  attachmentFileLink,
  buildAnnotationResolvers,
} from "./annotation-render.ts";

import { DEFAULT_TEMPLATES } from "#core/template/defaults.ts";

const blockedDecide = (
  path: string,
  origin: SourceOrigin,
): AttachmentSource => ({
  approved: false,
  path,
  origin,
  reason: "no-trusted-root",
});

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

const ctx = { dataDir: "/data", baseAttachmentPath: "/base" };
const PAPER = "file:///data/storage/ATCH2345/paper.pdf";

describe("attachmentFileLink", () => {
  it("anchors an annotation link to its page and to the annotation itself", () => {
    expect(
      attachmentFileLink(
        makeAttachment({ path: "storage:paper.pdf", linkMode: 0 }),
        ctx,
        { page: 3, annotation: "ANNX2345" },
      )(),
    ).toBe(`[paper.pdf](${PAPER}#page=3&zt-annotation=ANNX2345)`);
  });

  it("overrides the display text and subpath when given", () => {
    const link = attachmentFileLink(
      makeAttachment({ path: "storage:paper.pdf", linkMode: 0 }),
      ctx,
      { page: 3 },
    );
    expect(link()).toBe(`[paper.pdf](${PAPER}#page=3)`);
    expect(link("The PDF")).toBe(`[The PDF](${PAPER}#page=3)`);
    expect(link("The PDF", "#section")).toBe(`[The PDF](${PAPER}#section)`);
  });

  it("returns null for an unresolvable attachment", () => {
    expect(
      attachmentFileLink(
        makeAttachment({ path: "https://example.com", linkMode: 3 }),
        ctx,
      )(),
    ).toBeNull();
  });

  it("returns null for a malformed stored-file location", () => {
    expect(
      attachmentFileLink(
        makeAttachment({ path: "storage:sub/paper.pdf", linkMode: 0 }),
        ctx,
      )(),
    ).toBeNull();
  });

  it("returns null for a malformed item key", () => {
    expect(
      attachmentFileLink(
        makeAttachment({
          path: "storage:paper.pdf",
          linkMode: 0,
          key: "not-a-key",
        }),
        ctx,
      )(),
    ).toBeNull();
  });
});

describe("buildAnnotationResolvers", () => {
  it("resolves no filePath/fileLink for a malformed row and attempts no copy", () => {
    const resolveLink = vi.fn();
    const resolvers = buildAnnotationResolvers({
      zoteroPref: ctx,
      attachmentImport: { decide: blockedDecide, resolveLink },
    });
    const malformed = makeAttachment({
      path: "storage:sub/paper.pdf",
      linkMode: 0,
    });

    expect(resolvers.filePath(malformed)).toBeNull();
    expect(resolvers.fileLink(malformed)()).toBeNull();
    expect(resolveLink).not.toHaveBeenCalled();
  });
});

describe("attachmentFileLink with no local Zotero data directory", () => {
  it("renders an empty file link", () => {
    expect(
      attachmentFileLink(
        makeAttachment({ path: "storage:paper.pdf", linkMode: 0 }),
        { dataDir: null, baseAttachmentPath: null },
      )(),
    ).toBeNull();
  });
});

describe("the built-in note template", () => {
  const facade = new TemplateFacade();
  facade.define("note", DEFAULT_TEMPLATES.note, "liquid");
  facade.define("content", "", "liquid");
  const instant = Temporal.Instant.from("2024-01-01T00:00:00Z");
  const source: NoteSource = {
    item: {
      itemID: 2,
      libraryID: USER_LIBRARY_ID,
      groupID: null,
      key: "ITEM2345",
      indexedKey: "ITEM2345",
      dateAdded: instant,
      dateModified: instant,
      creators: [],
      primaryCreatorType: "author",
      customFields: new Map(),
      fields: { itemType: "journalArticle", title: "Paper" },
      baseFields: {
        publicationTitle: null,
        publisher: null,
        volume: null,
        issue: null,
        pages: null,
      },
      venue: null,
    },
    username: null,
    attachments: [makeAttachment({ path: "storage:paper.pdf", linkMode: 0 })],
    annotationsByAttachment: new Map(),
    tagsByItemID: new Map(),
    collectionsByItemID: new Map(),
    relatedItems: [],
    childNotes: [],
  };
  const noteOn = (zoteroPref: AttachmentPathContext) =>
    facade.render(
      "note",
      buildNoteContextFromSource(source, {
        annotation: buildAnnotationResolvers({
          zoteroPref,
          attachmentImport: { decide: blockedDecide, resolveLink: vi.fn() },
        }),
        item: {
          authorsShort: () => "",
          notePath: () => null,
          noteLink: () => null,
        },
      }),
    );

  it("has the same text with and without a local Zotero data directory", () => {
    const onDesktop = noteOn(ctx);
    expect(onDesktop).toContain(
      "[paper.pdf](obsidian://zotlit/open-in-reader?attachment-key=ATCH2345)",
    );
    expect(noteOn({ dataDir: null, baseAttachmentPath: null })).toBe(onDesktop);
  });
});
