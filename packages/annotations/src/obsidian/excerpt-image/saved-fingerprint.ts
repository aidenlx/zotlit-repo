import type {
  AnnotationRecord,
  AnnotationSource,
} from "#obsidian/annotation-repository/core/model.ts";
import { Effect } from "effect";

import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import { savedExcerptRequestFor } from "./request.ts";
import { ExcerptImageService } from "./service.ts";

export const savedFingerprints = Effect.gen(function* () {
  const images = yield* ExcerptImageService;
  const reads = yield* ZoteroReads;
  const pref = yield* ZoteroPref;
  return Effect.fnUntraced(function* (
    annotation: AnnotationRecord,
    source: AnnotationSource,
  ) {
    const request = yield* savedExcerptRequestFor({ annotation, source }).pipe(
      Effect.provideService(ZoteroReads, reads),
      Effect.provideService(ZoteroPref, pref),
    );
    if (!request) return null;
    const stored = yield* images.stored(request);
    return stored?.identity.fingerprint ?? null;
  });
});
