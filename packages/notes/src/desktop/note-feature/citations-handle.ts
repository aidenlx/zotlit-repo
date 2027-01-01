import type { Profile } from "#obsidian/profile/service.ts";
import type { Template } from "#obsidian/template/service.ts";
import type { Context } from "effect";
import { Effect } from "effect";

import type { AnnotationCitation } from "@zotlit/annotations/obsidian/annot-view/note-actions.ts";
import type { ExcerptPreparation } from "@zotlit/annotations/obsidian/excerpt-image/preparation.ts";
import type { EffectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import type { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import type { NoteIndex } from "@zotlit/plugin-services/obsidian/note-index/service.ts";
import type { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import type { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import { plainTemplateError } from "#core/template/errors.ts";
import { renderAnnotationCitation } from "#obsidian/note-feature/annotation-citation.ts";

export type NoteCitationServices =
  | ExcerptPreparation
  | Template
  | Profile
  | ZoteroReads
  | ZoteroPref
  | PluginSettings
  | NoteIndex;

export interface NoteCitations {
  renderAnnotationCitation(annotationKey: string): Promise<AnnotationCitation>;
}

export function bindNoteCitations(
  bridge: Pick<EffectBridge, "runPromise">,
  context: Context.Context<NoteCitationServices>,
): NoteCitations {
  const provide = <A, E>(effect: Effect.Effect<A, E, NoteCitationServices>) =>
    Effect.provideContext(effect, context);
  return {
    renderAnnotationCitation: (annotationKey) =>
      bridge
        .runPromise(provide(renderAnnotationCitation(annotationKey)))
        .catch((error: unknown) => {
          throw plainTemplateError(error);
        }),
  };
}
