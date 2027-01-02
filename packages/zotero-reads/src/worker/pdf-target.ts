import type { PdfTarget } from "#contract/rpc.ts";

import type { Annotation, Attachment, ZoteroDatabase } from "@zotlit/db";
import {
  annotationTypeToName,
  getAnnotationsByKey,
  getAttachmentByKey,
  getAttachmentsByIDs,
  getAttachmentsByParents,
  getItemDisplayRefByID,
  getItemIDsByKey,
  getItemTypeByKey,
  parseAnnotationPosition,
  resolveIndexedKeyLibraries,
} from "@zotlit/db";
import { linkModeToName } from "@zotlit/db/domain";

const PDF_TYPE = "application/pdf";

const isPdf = ({ contentType, linkMode }: Attachment): boolean =>
  contentType === PDF_TYPE &&
  (linkMode === null || linkModeToName(linkMode) !== "linked_url");

const fileOf = ({ indexedKey, path }: Attachment) => ({
  indexedKey,
  file:
    path
      ?.replace(/^(?:storage|attachments):/u, "")
      .split(/[/\\]/u)
      .at(-1) ?? null,
});

function pagesOf({ position }: Annotation) {
  const parsed = parseAnnotationPosition(position, PDF_TYPE);
  if (!("pageIndex" in parsed)) return null;
  const { pageIndex: first } = parsed;
  const goesOn =
    "nextPageRects" in parsed && parsed.nextPageRects !== undefined;
  return { first, end: first + (goesOn ? 2 : 1) };
}

export function pdfTargetOf(
  client: ZoteroDatabase,
  indexedKey: string,
): PdfTarget {
  const [found] = resolveIndexedKeyLibraries(client, [indexedKey]);
  if (!found) return { _tag: "NoRecord" };
  const { libraryID, key } = found;
  const itemType = getItemTypeByKey(client, libraryID, key);
  if (itemType === null) return { _tag: "NoRecord" };
  let annotation: Annotation | undefined;
  let attachment: Attachment | null | undefined;
  if (itemType === "annotation") {
    [annotation] = getAnnotationsByKey(client, [key], libraryID);
    [attachment] =
      annotation === undefined
        ? []
        : getAttachmentsByIDs(client, [annotation.parentItemID]);
  } else if (itemType === "attachment") {
    attachment = getAttachmentByKey(client, key, libraryID);
  } else {
    const papers = getItemIDsByKey(client, libraryID, [key]);
    const pdfs = getAttachmentsByParents(
      client,
      papers.map(({ itemID }) => itemID),
    ).filter(isPdf);
    if (pdfs.length === 0) return { _tag: "NoPdf" };
    if (pdfs.length > 1) return { _tag: "SeveralPdfs", pdfs: pdfs.map(fileOf) };
    [attachment] = pdfs;
  }
  if (!attachment) return { _tag: "NoRecord" };
  if (!isPdf(attachment))
    return { _tag: "NotAPdf", indexedKey: attachment.indexedKey };
  const { parentItemID } = attachment;
  const paper =
    parentItemID === null ? null : getItemDisplayRefByID(client, parentItemID);
  if (paper === null)
    return { _tag: "NoPaper", indexedKey: attachment.indexedKey };
  return {
    _tag: "Pdf",
    itemID: attachment.itemID,
    pdf: fileOf(attachment),
    paper: { indexedKey: paper.indexedKey, title: paper.title },
    annotation: annotation
      ? {
          indexedKey: annotation.indexedKey,
          type: annotationTypeToName(annotation.type),
          pageLabel: annotation.pageLabel,
          text: annotation.text,
          comment: annotation.comment,
          pages: pagesOf(annotation),
        }
      : null,
  };
}
