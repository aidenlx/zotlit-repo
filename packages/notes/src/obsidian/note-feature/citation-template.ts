import type { Profile } from "#obsidian/profile/service.ts";
import type { Template } from "#obsidian/template/service.ts";
import type { Context } from "effect";
import { Effect } from "effect";

import type { CitationTemplate } from "@zotlit/citations/obsidian/citation-suggest/register.ts";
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
          renderCitation(items, variant).pipe(
            Effect.mapError((error) => plainTemplateError(error)),
            Effect.provideContext(context),
          ),
        );
      } catch (cause) {
        if (cause instanceof InertTemplateError)
          return { inert: cause.message };
        throw cause;
      }
    },
  };
}
