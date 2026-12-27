import type { ExcerptRequest } from "#obsidian/excerpt-image/contract.ts";
import { createHash } from "node:crypto";

import { parseIndexedKey } from "@zotlit/zotero-types/keys";

import {
  EXCERPT_RENDERER_VERSION,
  excerptFingerprint,
  excerptSourceIdentity,
} from "#obsidian/excerpt-image/contract.ts";

const sha256 = (inputs: readonly unknown[]) =>
  createHash("sha256").update(JSON.stringify(inputs)).digest("hex");

export function excerptKey(request: ExcerptRequest, engine: string): string {
  const { annotation: a, source } = request;
  return sha256([
    EXCERPT_RENDERER_VERSION,
    engine,
    request.sourceScope,
    excerptSourceIdentity(source),
    request.libraryID,
    request.attachmentKey,
    a.key,
    excerptFingerprint(a),
  ]);
}

export function excerptAssetIdentity(
  attachmentIndexedKey: string,
  annotationIndexedKey: string,
): string {
  return sha256([
    "zotero",
    parseIndexedKey(attachmentIndexedKey)?.groupID ?? "user",
    attachmentIndexedKey,
    annotationIndexedKey,
  ]);
}

export function excerptAssetKey({
  attachmentKey,
  annotation,
}: ExcerptRequest): string {
  return sha256([
    EXCERPT_RENDERER_VERSION,
    excerptAssetIdentity(attachmentKey, annotation.key),
    excerptFingerprint(annotation),
  ]);
}
