import type { CitationVariant, CiteRef } from "@zotlit/db";
import * as m from "@zotlit/plugin-messages/messages.ts";

export type CitationTemplateAnswer =
  | { readonly kind: "text"; readonly text: string }
  | CitationTemplateRefusal;

export type CitationTemplateRefusal =
  | { readonly kind: "inert"; readonly message: string }
  | { readonly kind: "loading" }
  | { readonly kind: "failed"; readonly reason: string };

export interface CitationTemplate {
  renderCitation(
    citations: readonly CiteRef[],
    variant: CitationVariant,
  ): CitationTemplateAnswer | Promise<CitationTemplateAnswer>;
}

export function citationRefusalText(refusal: CitationTemplateRefusal): string {
  switch (refusal.kind) {
    case "inert":
      return refusal.message;
    case "loading":
      return m.notice_template_not_ready();
    case "failed":
      return m.notice_template_failed({ reason: refusal.reason });
  }
}
