import type {
  AnnotationRecord,
  AnnotationSource,
} from "#obsidian/annotation-repository/service.ts";

import { regex } from "@zotlit/config/regex";
import { basename } from "@zotlit/plugin-kernel/vault-path.ts";
import { sha256Hex } from "@zotlit/zotero-reads/worker/snapshot/sha256.ts";
import { parseIndexedKey } from "@zotlit/zotero-types/keys";

import { EXCERPT_IMAGE_EXTENSIONS } from "#core/excerpt-image/format.ts";

export interface ExcerptRequest {
  annotation: AnnotationRecord;
  source: AnnotationSource;
  sourceScope: string;
  attachmentKey: string;
  libraryID: number;
  pdfPath: string | null;
  syncedPdfMd5: string | null;
  zoteroPngPath: string | null;
}

export const EXCERPT_RENDERER_VERSION = 3;

const EXCERPT_ASSET_NAME = regex(
  "^zotlit-excerpt-(?<identity>[0-9a-f]{64})-[0-9a-f]{64}\\.(?<extension>[a-z]+)$",
);

export function excerptAssetIdentityOf(path: string): string | null {
  const name = EXCERPT_ASSET_NAME.exec(basename(path))?.groups;
  return name && EXCERPT_IMAGE_EXTENSIONS.has(name.extension)
    ? name.identity
    : null;
}

export function excerptAssetIdentity(
  attachmentIndexedKey: string,
  annotationIndexedKey: string,
): string {
  return sha256Hex(
    JSON.stringify([
      "zotero",
      parseIndexedKey(attachmentIndexedKey)?.groupID ?? "user",
      attachmentIndexedKey,
      annotationIndexedKey,
    ]),
  );
}

export function isOwnedExcerptAssetPath(
  path: string,
  identities: readonly string[],
): boolean {
  const identity = excerptAssetIdentityOf(path);
  return identity !== null && identities.includes(identity);
}

export function isLegacyExcerptAssetPath(
  path: string,
  annotationIndexedKey: string,
): boolean {
  return basename(path) === `${parseIndexedKey(annotationIndexedKey)?.key}.png`;
}

export function excerptFingerprint(annotation: AnnotationRecord): string {
  const p = annotation.position;
  if (annotation.type === "ink" && p.kind === "pdf-ink")
    return JSON.stringify([
      "ink",
      p.pageIndex,
      p.width,
      p.paths,
      annotation.color?.toLowerCase() ?? null,
    ]);
  if (annotation.type === "image" && p.kind === "pdf-rects")
    return JSON.stringify(["image", p.pageIndex, p.rects[0]]);
  return JSON.stringify([annotation.type, p.kind]);
}

export function excerptSourceIdentity(source: AnnotationSource): unknown[] {
  if (source.kind === "zotero-db")
    return source.database.serverID
      ? ["zotero", source.database.serverID]
      : ["zotero-db", source.database.userID, source.database.localUserKey];
  return source.serverID ? ["zotero", source.serverID] : ["zotero-local-api"];
}

export function excerptSourceIdentities(source: AnnotationSource): unknown[][] {
  return [
    excerptSourceIdentity(source),
    source.kind === "zotero-db"
      ? [
          source.kind,
          source.database.userID,
          source.database.localUserKey,
          source.database.serverID,
          source.libraryID,
        ]
      : [source.kind, source.serverID],
  ];
}

export function excerptAnnotationIdentity(request: ExcerptRequest): unknown[] {
  return [
    request.sourceScope,
    excerptSourceIdentity(request.source),
    request.attachmentKey,
    request.annotation.key,
  ];
}

export function excerptAnnotationRecord(request: ExcerptRequest): string {
  return JSON.stringify(excerptAnnotationIdentity(request));
}

export interface ExcerptSummary {
  zotero: number;
  unchecked: number;
  unavailable: number;
  notRefreshed?: number;
}
