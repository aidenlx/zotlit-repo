import { isItemKey } from "./keys.ts";

function libraryPath(groupID: number | null): string {
  return groupID == null ? "library" : `groups/${groupID}`;
}

export function itemSelectUri(key: string, groupID: number | null): string {
  return `zotero://select/${libraryPath(groupID)}/items/${key}`;
}

export interface AnnotationOpenUriOptions {
  attachmentKey: string;
  annotationKey: string;
  pageLabel: string | null;
  groupID: number | null;
}

export function attachmentOpenUri(key: string, groupID: number | null): string {
  return `zotero://open/${libraryPath(groupID)}/items/${key}`;
}

export const pdfOpenUri = (
  key: string,
  groupID: number | null,
  params: string,
): string => `zotero://open-pdf/${libraryPath(groupID)}/items/${key}?${params}`;

export const pdfPageOpenUri = (
  key: string,
  groupID: number | null,
  pageNumber: number,
): string => pdfOpenUri(key, groupID, `page=${pageNumber}`);

export function annotationOpenUri({
  attachmentKey,
  annotationKey,
  pageLabel,
  groupID,
}: AnnotationOpenUriOptions): string {
  const params = new URLSearchParams([["annotation", annotationKey]]);
  if (pageLabel) params.set("page", pageLabel);
  params.sort();
  return `${attachmentOpenUri(attachmentKey, groupID)}?${params.toString()}`;
}

const GROUP_ID_RE = /^[1-9]\d*$/;

function parseLibraryItemUri(
  url: string,
  host: "select" | "open" | "open-pdf",
): { parsed: URL; key: string; groupID: number | null } | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "zotero:" || parsed.host !== host) return null;

  const segments = parsed.pathname.split("/").slice(1);
  let groupID: number | null;
  let rest: string[];
  if (segments[0] === "library") {
    groupID = null;
    rest = segments.slice(1);
  } else if (segments[0] === "groups" && GROUP_ID_RE.test(segments[1] ?? "")) {
    groupID = Number(segments[1]);
    rest = segments.slice(2);
  } else {
    return null;
  }
  const [items, key, ...extra] = rest;
  if (items !== "items" || key === undefined || extra.length > 0) return null;
  return { parsed, key, groupID };
}

export function parseItemSelectUri(
  url: string,
): { key: string; groupID: number | null } | null {
  const uri = parseLibraryItemUri(url, "select");
  if (!uri || !isItemKey(uri.key)) return null;
  return { key: uri.key, groupID: uri.groupID };
}

export function parseAnnotationOpenUri(
  url: string,
): AnnotationOpenUriOptions | null {
  const uri = parseLibraryItemUri(url, "open");
  if (!uri) return null;
  const { parsed, key: attachmentKey, groupID } = uri;

  const annotationKey = parsed.searchParams.get("annotation");
  if (
    !isItemKey(attachmentKey) ||
    annotationKey === null ||
    !isItemKey(annotationKey)
  )
    return null;

  return {
    attachmentKey,
    annotationKey,
    pageLabel: parsed.searchParams.get("page") || null,
    groupID,
  };
}

export function parsePdfOpenUri(
  url: string,
): { key: string; groupID: number | null; params: string } | null {
  const uri = parseLibraryItemUri(url, "open-pdf");
  if (!uri || !isItemKey(uri.key)) return null;
  return {
    key: uri.key,
    groupID: uri.groupID,
    params: uri.parsed.search.slice(1),
  };
}
