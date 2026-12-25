import type { TemplateFailure } from "#obsidian/template/service.ts";
import { Cause, Effect } from "effect";

import type { CitationTemplateAnswer } from "@zotlit/citations/obsidian/citation-suggest/template-answer.ts";
import type { CitationVariant, CiteRef } from "@zotlit/db";
import { formatErrorMessage } from "@zotlit/obsidian-kit/toast.ts";

import { Profile } from "#obsidian/profile/service.ts";
import { Template } from "#obsidian/template/service.ts";

/** Answers at once: a caller of the editor cannot wait for the templates. */
export const renderCitation = Effect.fn("NoteFeature.renderCitation")(
  function* (
    items: readonly CiteRef[],
    variant: CitationVariant,
  ): Effect.fn.Return<
    CitationTemplateAnswer,
    TemplateFailure,
    Profile | Template
  > {
    const template = yield* Template;
    const profile = yield* Profile;
    for (const load of [template, profile]) {
      const outcome = yield* load.outcome;
      switch (outcome.state) {
        case "waiting":
        case "running":
          return { kind: "loading" };
        case "failed":
          return {
            kind: "failed",
            reason: formatErrorMessage(Cause.squash(outcome.cause)),
          };
        case "ready":
          break;
      }
    }
    const text = yield* template.renderCitation(items, variant);
    return { kind: "text", text };
  },
);
