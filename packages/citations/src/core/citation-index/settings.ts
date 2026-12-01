import { Schema } from "effect";

import { isLanguageTag } from "@zotlit/plugin-kernel/language-tag.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { settingsSlice } from "@zotlit/plugin-services/core/settings/slice.ts";
import type { SliceSettings } from "@zotlit/plugin-services/core/settings/slice.ts";

const hoverAction = Schema.Literals(["off", "popover", "page-preview"]);
export type HoverAction = typeof hoverAction.Type;

export const citationSettings = settingsSlice(
  {
    "citation.editor-suggester": Schema.Boolean,
    "citation.at-trigger": Schema.Boolean,
    "citation.annotation-trigger": Schema.String,
    "citation.pandoc-citations": Schema.Boolean,
    "citation.wikilink-citations": Schema.Boolean,
    "citation.annotation-citations": Schema.Boolean,
    "citation.graph-citations": Schema.Boolean,
    "citation.show-formatted": Schema.Boolean,
    "citation.render-annotation-citations": Schema.Boolean,
    "citation.open-as-links": Schema.Boolean,
    "citation.locale": Schema.NullOr(Schema.String),
    "citation.hover-action": hoverAction,
    "citation.hover-require-mod-source": Schema.Boolean,
    "citation.hover-require-mod-live-preview": Schema.Boolean,
    "citation.hover-require-mod-reading": Schema.Boolean,
    "citation.hover-require-mod-graph": Schema.Boolean,
  },
  {
    "citation.editor-suggester": true,
    "citation.at-trigger": false,
    "citation.annotation-trigger": "[>",
    "citation.pandoc-citations": true,
    "citation.wikilink-citations": false,
    "citation.annotation-citations": false,
    "citation.graph-citations": true,
    "citation.show-formatted": true,
    "citation.render-annotation-citations": false,
    "citation.open-as-links": false,
    "citation.locale": null,
    "citation.hover-action": "popover",
    "citation.hover-require-mod-source": true,
    "citation.hover-require-mod-live-preview": false,
    "citation.hover-require-mod-reading": false,
    "citation.hover-require-mod-graph": false,
  },
);

declare module "@zotlit/plugin-services/core/settings/schema.ts" {
  // oxlint-disable-next-line typescript/no-empty-object-type -- the slice adds its keys by declaration merging
  interface SettingsRegistry extends SliceSettings<typeof citationSettings> {}
}

export function citationLocaleError(locale: string): string | undefined {
  if (locale === "" || isLanguageTag(locale)) return undefined;
  return m.settings_citation_locale_invalid();
}
