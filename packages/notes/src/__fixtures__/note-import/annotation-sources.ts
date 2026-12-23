import { USER_LIBRARY_ID } from "@zotlit/db";
import type { Annotation, AnnotationSources, Attachment, Item } from "@zotlit/db";

const DATE = Temporal.Instant.from("2024-01-01T00:00:00Z");

const ATTACHMENT: Attachment = {
  itemID: 2,
  libraryID: USER_LIBRARY_ID,
  groupID: null,
  key: "ATCH2345",
  indexedKey: "ATCH2345",
  parentItemID: 1,
  path: "storage:paper.pdf",
  contentType: "application/pdf",
  linkMode: 0,
  dateAdded: DATE,
  dateModified: DATE,
};

export function annotationSources(
  parentItem: Item,
  annotations: readonly (Pick<Annotation, "key"> & Partial<Annotation>)[],
): AnnotationSources {
  const attachment = { ...ATTACHMENT, parentItemID: parentItem.itemID };
  return {
    annotations: annotations.map((annotation, index) => ({
      groupID: null,
      itemID: 100 + index,
      indexedKey: annotation.key,
      libraryID: USER_LIBRARY_ID,
      dateAdded: DATE,
      dateModified: DATE,
      version: 0,
      syncedVersion: 0,
      type: 1,
      text: "excerpt",
      comment: null,
      color: "#ffd400",
      pageLabel: "1",
      tags: [],
      sortIndex: "00000|000000|00000",
      position: { pageIndex: 0 },
      authorName: null,
      isExternal: false,
      createdByUserID: null,
      parentItemID: attachment.itemID,
      parentKey: attachment.key,
      ...annotation,
    })),
    attachments: [attachment],
    parentItems: [parentItem],
    tagsByItemID: new Map(),
    username: null,
  };
}
