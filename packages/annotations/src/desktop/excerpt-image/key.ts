import type { ExcerptRequest } from "#obsidian/excerpt-image/contract.ts";
import { createHash } from "node:crypto";

import {
  EXCERPT_RENDERER_VERSION,
  excerptAssetIdentity,
  excerptFingerprint,
} from "#obsidian/excerpt-image/contract.ts";

export function excerptKey({
  attachmentKey,
  annotation,
  syncedPdfMd5,
}: ExcerptRequest): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        EXCERPT_RENDERER_VERSION,
        excerptAssetIdentity(attachmentKey, annotation.key),
        excerptFingerprint(annotation),
        syncedPdfMd5,
      ]),
    )
    .digest("hex");
}
