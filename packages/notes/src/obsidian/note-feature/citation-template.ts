import type { Profile } from "#obsidian/profile/service.ts";
import type { Template } from "#obsidian/template/service.ts";
import type { Context } from "effect";
import { Effect, Schema } from "effect";

import type { CitationTemplate } from "@zotlit/citations/obsidian/citation-suggest/template-answer.ts";
import type { EffectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";

import { renderCitation } from "./citation.ts";

import {
  InertTemplateError,
  plainTemplateError,
} from "#core/template/errors.ts";

export function citationTemplateOf(
  bridge: Pick<EffectBridge, "runSync">,
  context: Context.Context<Template | Profile>,
): CitationTemplate {
  return {
    renderCitation(items, variant) {
      try {
        return bridge.runSync(
          renderCitation(items, variant).pipe(Effect.provideContext(context)),
        );
      } catch (cause) {
        const error = plainTemplateError(cause);
        if (Schema.is(InertTemplateError)(error))
          return { kind: "inert", message: error.message };
        throw error;
      }
    },
  };
}
