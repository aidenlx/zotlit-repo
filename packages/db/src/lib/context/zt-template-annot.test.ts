import type { AnnotationFileLinkAnchor } from "#lib/zt-annot-anchor.ts";
import type { Annotation } from "#lib/zt-annot.ts";
import { describe, expect, it, vi } from "vitest";

import type {
  AnnotationTemplateDataInput,
  TemplateAnnotation,
} from "./zt-template-annot.ts";
import {
  annotationToTemplateData,
  withAnnotationCitation,
} from "./zt-template-annot.ts";
import type { TemplateAttachment } from "./zt-template-attach.ts";

import { USER_LIBRARY_ID } from "#lib/constants.ts";

function makeAnnotation(overrides?: Partial<Annotation>): Annotation {
  return {
    groupID: null,
    itemID: 1,
    key: "ANNO0001",
    indexedKey: "ANNO0001",
    libraryID: USER_LIBRARY_ID,
    dateAdded: Temporal.Instant.from("2024-01-01T00:00:00Z"),
    dateModified: Temporal.Instant.from("2024-01-01T00:00:00Z"),
    version: 0,
    syncedVersion: 0,
    type: 1,
    text: "excerpt",
    comment: null,
    color: "#ffd400",
    pageLabel: "42",
    tags: [],
    sortIndex: "00000|000000|00000",
    position: { pageIndex: 41 },
    authorName: null,
    isExternal: false,
    createdByUserID: null,
    parentItemID: 10,
    parentKey: "ATCH0001",
    ...overrides,
  };
}

const parentAttachment: TemplateAttachment = {
  key: "ATCH0001",
  indexedKey: "ATCH0001",
  filename: "paper.pdf",
  contentType: "application/pdf",
  linkMode: "imported_file",
  backlink: "zotero://open-pdf/library/items/ATCH0001",
  filePath: "/abs/paper.pdf",
  fileLink: () => "[paper.pdf](file:///abs/paper.pdf)",
  readerLink: () =>
    "[paper.pdf](obsidian://zotlit/open-in-reader?attachment-key=ATCH0001)",
};

function makeTemplateData(
  overrides?: Partial<Annotation>,
  fileLink: AnnotationTemplateDataInput["fileLink"] = () => () => null,
): TemplateAnnotation {
  return annotationToTemplateData({
    annotation: makeAnnotation(overrides),
    tags: [],
    getParentAttachment: () => parentAttachment,
    getParentItem: () => null,
    annotationImageLink: () => null,
    fileLink,
  });
}

function anchorsFor(
  overrides?: Partial<Annotation>,
): (AnnotationFileLinkAnchor | undefined)[] {
  const anchors: (AnnotationFileLinkAnchor | undefined)[] = [];
  makeTemplateData(overrides, (anchor) => {
    anchors.push(anchor);
    return () => null;
  });
  return anchors;
}

describe("fileLink", () => {
  it("anchors to the page and to the scoped Indexed Key of the annotation", () => {
    expect(anchorsFor({ groupID: 12, indexedKey: "ANNO0001g12" })).toEqual([
      { page: 42, annotation: "ANNO0001g12" },
    ]);
  });

  it("anchors nothing for a position that carries no page", () => {
    expect(anchorsFor({ position: {} })).toEqual([undefined]);
    expect(makeTemplateData({ position: {} }).page).toBeNull();
  });
});

describe("text", () => {
  it("is Markdown that keeps the text after an angle bracket", () => {
    const annotation = makeTemplateData({
      text: "a <i>List<String></i> type",
    });
    expect(annotation.text).toBe("a _List&lt;String>_ type");
    expect([annotation].map(String)).toEqual([annotation.text]);
  });

  it("shows its dollar signs as typed, while a comment can hold math", () => {
    const typed =
      "df$age and x<y$sex, `a$b`, <b>$5</b>, <https://a.b/$c>, https://a.b/?q=$c&r=$d www.a.b/$e";
    const { text, comment } = makeTemplateData({ text: typed, comment: typed });
    expect(text).toBe(
      "df\\$age and x&lt;y\\$sex, `a$b`, **\\$5**, <https://a.b/$c>, https://a.b/?q=$c&r=$d www.a.b/$e",
    );
    expect(comment).toBe(
      "df$age and x<y$sex, `a$b`, **$5**, <https://a.b/$c>, https://a.b/?q=$c&r=$d www.a.b/$e",
    );
  });
});

describe("withAnnotationCitation", () => {
  it("lists the citation, and renders it only when a template reads it", () => {
    const render = vi.fn(() => "[@doe2020, p. 42]");
    const root = withAnnotationCitation(makeTemplateData(), render);

    expect(Object.keys(root)).toContain("citation");
    expect(render).not.toHaveBeenCalled();
    expect(root.citation).toBe("[@doe2020, p. 42]");
    expect(render).toHaveBeenCalledOnce();
  });
});
