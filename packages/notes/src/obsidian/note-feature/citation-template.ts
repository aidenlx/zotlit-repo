import type { Profile } from "#obsidian/profile/service.ts";
import type { Template } from "#obsidian/template/service.ts";
import { Context } from "effect";
import { Effect, Schema } from "effect";

import { CitationParse } from "@zotlit/citations/obsidian/citation-parse/service.ts";
import type { CitationTemplate } from "@zotlit/citations/obsidian/citation-suggest/template-answer.ts";
import type { EffectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";

import { renderCitation } from "./citation.ts";

import {
  InertTemplateError,
  plainTemplateError,
} from "#core/template/errors.ts";

export function citationTemplateOf(
  bridge: Pick<EffectBridge, "runSync" | "runPromise">,
  context: Context.Context<Template | Profile | CitationParse>,
): CitationTemplate {
  return {
    async renderCitation(items, variant) {
      try {
        const answer = bridge.runSync(
          renderCitation(items, variant).pipe(Effect.provideContext(context)),
        );
        if (answer.kind !== "text" || !answer.text.includes("@")) return answer;
        const { text } = answer;
        const parser = Context.get(context, CitationParse);
        const { record } = await bridge.runPromise(
          parser.parse({ path: "", generation: 0, text }),
        );
        if (
          (text.startsWith("[") ||
            text.startsWith("@") ||
            text.startsWith("-@")) &&
          items.some(
            (item) =>
              item.citationKey != null &&
              !record.citekeys.some((key) => key.raw === item.citationKey),
          )
        ) {
          return { kind: "failed", reason: text };
        }
        return answer;
      } catch (cause) {
        const error = plainTemplateError(cause);
        if (Schema.is(InertTemplateError)(error))
          return { kind: "inert", message: error.message };
        throw error;
      }
    },
  };
}
