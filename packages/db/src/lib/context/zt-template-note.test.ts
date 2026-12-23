import type { Annotation } from "#lib/zt-annot.ts";
import type { Attachment } from "#lib/zt-attach.ts";
import type { ItemTag, Tag } from "#lib/zt-tag.ts";
import type { BaseItem, Item } from "#queries/items.ts";
import { describe, expect, it } from "vitest";

import type { ItemFields } from "@zotlit/zotero-types";

import type { TemplateFilenameItemData } from "./zt-template-item.ts";
import type {
  NoteContextInput,
  NoteTemplateContext,
} from "./zt-template-note.ts";
import { buildFilenameContext, buildNoteContext } from "./zt-template-note.ts";

import { itemBaseFields } from "#__fixtures__/item.ts";
import { USER_LIBRARY_ID } from "#lib/constants.ts";
import { resolveVenue } from "#lib/zt-venue.ts";

function makeItem(
  fields: { itemType: string } & Record<string, string | null>,
  base?: Partial<BaseItem> & Pick<Partial<Item>, "groupID">,
): Item {
  const baseFields = itemBaseFields(fields as ItemFields);
  return {
    itemID: 1,
    libraryID: USER_LIBRARY_ID,
    key: "ITEM2345",
    indexedKey: "ITEM2345",
    dateAdded: Temporal.Instant.from("2024-01-15T10:00:00Z"),
    dateModified: Temporal.Instant.from("2024-01-15T10:00:00Z"),
    creators: [],
    primaryCreatorType: "author",
    customFields: new Map(),
    groupID: null,
    ...base,
    fields: fields as ItemFields,
    baseFields,
    venue: resolveVenue(baseFields),
  };
}

function makeAttachment(overrides: Partial<Attachment>): Attachment {
  return {
    itemID: 10,
    libraryID: USER_LIBRARY_ID,
    groupID: null,
    key: "ATCH0001",
    indexedKey: "ATCH0001",
    parentItemID: 1,
    path: "storage:paper.pdf",
    contentType: "application/pdf",
    linkMode: 0,
    dateAdded: Temporal.Instant.from("2024-01-01T00:00:00Z"),
    dateModified: Temporal.Instant.from("2024-01-01T00:00:00Z"),
    ...overrides,
  };
}

function makeAnnotation(overrides: Partial<Annotation>): Annotation {
  return {
    itemID: 100,
    key: "ANNO0001",
    indexedKey: "ANNO0001",
    libraryID: USER_LIBRARY_ID,
    groupID: null,
    dateAdded: Temporal.Instant.from("2024-01-01T00:00:00Z"),
    dateModified: Temporal.Instant.from("2024-01-01T00:00:00Z"),
    version: 0,
    syncedVersion: 0,
    type: 1,
    text: "excerpt",
    comment: null,
    color: "#ffd400",
    pageLabel: "5",
    tags: [],
    sortIndex: "0",
    position: { pageIndex: 0, rects: [] },
    authorName: null,
    isExternal: false,
    createdByUserID: null,
    parentItemID: 10,
    parentKey: "ATCH0001",
    ...overrides,
  };
}

function itemTag(itemID: number, tag: Tag, type: 0 | 1 = 0): ItemTag {
  return { itemID, tag, type };
}

function noteContext(
  input: Partial<NoteContextInput> & Pick<NoteContextInput, "item">,
): NoteTemplateContext {
  return buildNoteContext({
    username: null,
    attachments: [],
    annotationsByAttachment: new Map(),
    tagsByItemID: new Map(),
    collectionsByItemID: new Map(),
    relatedItems: [],
    authorsShort: () => "",
    filePath: () => null,
    fileLink: () => () => null,
    commentToMarkdown: (html) => html,
    notePath: () => "",
    noteLink: () => "",
    annotationImageLink: () => null,
    ...input,
  });
}

describe("buildNoteContext", () => {
  it("assembles backlink, attachments, flattened annotations and parents", () => {
    const item = makeItem(
      {
        itemType: "journalArticle",
        title: "A Study",
        citationKey: "smith2024",
      },
      {
        creators: [
          {
            firstName: "Jane",
            lastName: "Smith",
            creatorType: "author",
            fieldMode: 0,
          },
          {
            firstName: "Ed",
            lastName: "Jones",
            creatorType: "editor",
            fieldMode: 0,
          },
        ],
      },
    );
    const attachment = makeAttachment({});
    const annotation = makeAnnotation({ comment: "<i>raw</i>" });
    const itemTagRecord = { tagID: 1, name: "zt" };
    const annotTagRecord = { tagID: 2, name: "claim" };

    const ctx = noteContext({
      item,
      attachments: [attachment],
      annotationsByAttachment: new Map([[attachment.itemID, [annotation]]]),
      tagsByItemID: new Map([
        [item.itemID, [itemTag(item.itemID, itemTagRecord)]],
        [annotation.itemID, [itemTag(annotation.itemID, annotTagRecord, 1)]],
      ]),
      authorsShort: () => "Smith et al.",
      filePath: () => "/x/paper.pdf",
      fileLink:
        (_attachment, anchor) =>
        (alias = "paper.pdf") =>
          anchor?.page == null
            ? `[${alias}](file:///x/paper.pdf)`
            : `[${alias}](file:///x/paper.pdf#page=${anchor.page})`,
      commentToMarkdown: (html) => `md(${html})`,
      annotationImageLink: (annotation) => () => `[[${annotation.key}.png]]`,
    });

    expect(ctx.backlink).toBe("zotero://select/library/items/ITEM2345");
    expect(ctx.librarylink).toBe(
      "obsidian://zotlit/show-in-library?item-key=ITEM2345",
    );
    expect(ctx.tags).toEqual([{ name: "zt", type: "manual" }]);
    expect(ctx.authorsShort).toBe("Smith et al.");

    expect(ctx.attachments).toHaveLength(1);
    expect(ctx.attachments[0]!.fileLink()).toBe(
      "[paper.pdf](file:///x/paper.pdf)",
    );

    expect(ctx.annotations).toHaveLength(1);
    const annot = ctx.annotations[0]!;
    expect(annot.backlink).toBe(
      "zotero://open/library/items/ATCH0001?annotation=ANNO0001&page=5",
    );
    expect(annot.imgLink?.()).toBe("[[ANNO0001.png]]");
    expect(annot.commentHtml).toBe("<i>raw</i>");
    expect(annot.comment).toBe("md(<i>raw</i>)");
    expect(annot.page).toBe(1);
    expect(annot.type).toBe("highlight");
    expect(annot.fileLink("p. 1")).toBe("[p. 1](file:///x/paper.pdf#page=1)");
    expect(ctx.attachments[0]!.filePath).toBe("/x/paper.pdf");
    expect(annot.tags).toEqual([{ name: "claim", type: "auto" }]);
    expect(annot.parentAttachment).toBe(ctx.attachments[0]);
    expect(annot.parentItem?.citationKey).toBe("smith2024");

    expect(ctx.authors.map((a) => a.family)).toEqual(["Smith"]);
    expect(ctx.notes).toEqual([]);
  });

  it("normalizes empty-string annotation fields to null", () => {
    const attachment = makeAttachment({});
    const annotation = makeAnnotation({
      text: "",
      comment: "",
      pageLabel: "",
      authorName: "",
    });

    const ctx = noteContext({
      item: makeItem({ itemType: "journalArticle" }),
      attachments: [attachment],
      annotationsByAttachment: new Map([[attachment.itemID, [annotation]]]),
    });

    const annot = ctx.annotations[0]!;
    expect(annot.text).toBeNull();
    expect(annot.commentHtml).toBeNull();
    expect(annot.pageLabel).toBeNull();
    expect(annot.authorName).toBeNull();
    expect(annot.comment).toBeNull();
    expect(annot.imgLink).toBeNull();
  });

  it("normalizes a commentToMarkdown '' result to a null comment", () => {
    const attachment = makeAttachment({});
    const annotation = makeAnnotation({ comment: "<i></i>" });

    const ctx = noteContext({
      item: makeItem({ itemType: "journalArticle" }),
      attachments: [attachment],
      annotationsByAttachment: new Map([[attachment.itemID, [annotation]]]),
      commentToMarkdown: () => "",
    });

    expect(ctx.annotations[0]!.commentHtml).toBe("<i></i>");
    expect(ctx.annotations[0]!.comment).toBeNull();
  });

  it("maps related items title-sorted with flattened authors, untitled last", () => {
    const related = [
      makeItem(
        { itemType: "journalArticle", title: "Beta", citationKey: "b2024" },
        {
          itemID: 2,
          key: "RELB2345",
          indexedKey: "RELB2345",
          creators: [
            {
              firstName: "A",
              lastName: "Adams",
              creatorType: "author",
              fieldMode: 0,
            },
            {
              firstName: "E",
              lastName: "Eng",
              creatorType: "editor",
              fieldMode: 0,
            },
          ],
        },
      ),
      makeItem(
        { itemType: "book", title: null },
        { itemID: 3, key: "RELN2345", indexedKey: "RELN2345" },
      ),
      makeItem(
        { itemType: "journalArticle", title: "Alpha" },
        { itemID: 4, key: "RELA2345", indexedKey: "RELA2345g99", groupID: 99 },
      ),
    ];

    const betaTag = { tagID: 7, name: "method" };
    const ctx = noteContext({
      username: "sample-reader",
      item: makeItem({ itemType: "journalArticle" }),
      tagsByItemID: new Map([[2, [itemTag(2, betaTag)]]]),
      relatedItems: related,
      authorsShort: (item) => `short:${item.key}`,
    });

    expect(ctx.relatedItems.map((r) => r.title)).toEqual([
      "Alpha",
      "Beta",
      null,
    ]);
    const beta = ctx.relatedItems[1]!;
    expect(beta.backlink).toBe("zotero://select/library/items/RELB2345");
    expect(beta.authors.map((a) => a.family)).toEqual(["Adams"]);
    expect(beta.authorsShort).toBe("short:RELB2345");
    expect(beta.tags.map((t) => t.name)).toEqual(["method"]);
    expect(beta.weblink).toBe(
      "https://www.zotero.org/sample-reader/items/RELB2345",
    );
    expect(ctx.relatedItems[0]!.backlink).toBe(
      "zotero://select/groups/99/items/RELA2345",
    );
    expect(ctx.relatedItems[0]!.weblink).toBe(
      "https://www.zotero.org/groups/99/items/RELA2345",
    );
    expect(ctx.relatedItems[0]!.librarylink).toBe(
      "obsidian://zotlit/show-in-library?item-key=RELA2345g99",
    );
  });

  it("attaches lazy note path and note link helpers to root and related items", () => {
    const related = makeItem(
      { itemType: "journalArticle", title: "Related", citationKey: "rel2024" },
      { itemID: 2, key: "REL12345", indexedKey: "REL12345" },
    );
    const calls: string[] = [];

    const ctx = noteContext({
      item: makeItem(
        { itemType: "journalArticle", citationKey: "main2024" },
        { indexedKey: "MAIN2345" },
      ),
      relatedItems: [related],
      notePath: (item) => {
        calls.push(`path:${item.indexedKey}`);
        return `notes/${item.indexedKey}.md`;
      },
      noteLink: (item, alias) => {
        calls.push(`link:${item.indexedKey}:${alias ?? ""}`);
        return alias
          ? `[[${item.indexedKey}|${alias}]]`
          : `[[${item.indexedKey}]]`;
      },
    });

    expect(calls).toEqual([]);
    expect(ctx.notePath).toBe("notes/MAIN2345.md");
    expect(ctx.noteLink("Main")).toBe("[[MAIN2345|Main]]");
    expect(ctx.relatedItems[0]!.notePath).toBe("notes/REL12345.md");
    expect(ctx.relatedItems[0]!.noteLink()).toBe("[[REL12345]]");
    expect(calls).toEqual([
      "path:MAIN2345",
      "link:MAIN2345:Main",
      "path:REL12345",
      "link:REL12345:",
    ]);
  });

  it("hands the notePath/noteLink resolvers the inert item-own twin, not the live context", () => {
    const mainCollections = [{ key: "COLLMAIN", name: "Main", path: ["Main"] }];
    const relatedCollections = [
      { key: "COLLREL0", name: "Related", path: ["Related"] },
    ];
    const related = makeItem(
      { itemType: "journalArticle", title: "Related", citationKey: "rel2024" },
      { itemID: 2, key: "REL12345", indexedKey: "REL12345" },
    );

    const captured: TemplateFilenameItemData[] = [];
    const ctx = noteContext({
      item: makeItem(
        { itemType: "journalArticle", citationKey: "main2024" },
        { indexedKey: "MAIN2345" },
      ),
      collectionsByItemID: new Map([
        [1, mainCollections],
        [2, relatedCollections],
      ]),
      relatedItems: [related],
      notePath: (item) => {
        captured.push(item);
        return "";
      },
    });

    expect(ctx.notePath).toBe("");
    expect(ctx.relatedItems[0]!.notePath).toBe("");

    expect(captured).toHaveLength(2);
    const [main, rel] = captured as [
      TemplateFilenameItemData,
      TemplateFilenameItemData,
    ];

    expect(Object.getOwnPropertyDescriptor(main, "notePath")?.value).toBe("");
    expect(main.noteLink()).toBe("");
    expect("annotations" in main).toBe(false);
    expect("relatedItems" in main).toBe(false);
    expect(main.indexedKey).toBe("MAIN2345");
    expect(main.citationKey).toBe("main2024");
    expect(main.collections).toBe(mainCollections);

    expect(Object.getOwnPropertyDescriptor(rel, "notePath")?.value).toBe("");
    expect(rel.noteLink()).toBe("");
    expect("annotations" in rel).toBe(false);
    expect("relatedItems" in rel).toBe(false);
    expect(rel.indexedKey).toBe("REL12345");
    expect(rel.citationKey).toBe("rel2024");
    expect(rel.collections).toBe(relatedCollections);
  });
});

describe("buildFilenameContext", () => {
  it("gives the primary creators and the author summary, and no note path or link yet", () => {
    const ctx = buildFilenameContext({
      item: makeItem(
        { itemType: "book", title: "Edited Work" },
        {
          creators: [
            {
              firstName: "Ruth",
              lastName: "Davis",
              creatorType: "editor",
              fieldMode: 0,
            },
          ],
        },
      ),
      tags: [],
      collections: [],
      authorsShort: () => "Davis",
    });

    expect(ctx.authors).toMatchObject([{ family: "Davis", role: "editor" }]);
    expect(ctx.authorsShort).toBe("Davis");
    expect(ctx.notePath).toBe("");
    expect(ctx.noteLink("alias", "#sub")).toBe("");
  });
});
