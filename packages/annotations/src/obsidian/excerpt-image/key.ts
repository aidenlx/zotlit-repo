import { sha256Hex } from "@zotlit/zotero-reads/worker/snapshot/sha256.ts";

import type { ExcerptInputs } from "./contract.ts";
import {
  EXCERPT_RENDERER_VERSION,
  excerptAssetIdentity,
  excerptFingerprint,
} from "./contract.ts";

export function excerptKey({
  attachmentKey,
  annotation,
  syncedPdfMd5,
}: ExcerptInputs): string {
  return sha256Hex(
    JSON.stringify([
      EXCERPT_RENDERER_VERSION,
      excerptAssetIdentity(attachmentKey, annotation.key),
      excerptFingerprint(annotation),
      syncedPdfMd5,
    ]),
  );
}
