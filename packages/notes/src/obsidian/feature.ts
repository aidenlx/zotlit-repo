import { Effect, Stream } from "effect";

import { ExcerptPreparation } from "@zotlit/annotations/obsidian/excerpt-image/preparation.ts";
import { CitationLookup } from "@zotlit/citations/obsidian/citation-index/lookup-service.ts";
import { CitationIndex } from "@zotlit/citations/obsidian/citation-index/service.ts";
import { citationsPageSlots } from "@zotlit/citations/obsidian/citation-index/settings-page.ts";
import type { CitationParse } from "@zotlit/citations/obsidian/citation-parse/service.ts";
import { registerCitationSuggest } from "@zotlit/citations/obsidian/citation-suggest/register.ts";
import { ProfileStyles } from "@zotlit/citations/obsidian/pandoc/profile-styles.ts";
import { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import { AttachmentImport } from "@zotlit/plugin-services/obsidian/attachment-import/tag.ts";
import { bindItemLookup } from "@zotlit/plugin-services/obsidian/item-lookup/handle.ts";
import { ItemLookup } from "@zotlit/plugin-services/obsidian/item-lookup/service.ts";
import { NoteIndex } from "@zotlit/plugin-services/obsidian/note-index/service.ts";
import type { SettingsKey } from "@zotlit/plugin-services/obsidian/setting-tab/context.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import { UseLedger } from "@zotlit/plugin-services/obsidian/use-ledger/service.ts";
import {
  defineFeature,
  registration,
  serviceGroup,
} from "@zotlit/plugin-shell/obsidian/feature.ts";
import { advancedPageSlots } from "@zotlit/plugin-shell/obsidian/setting-pages/advanced.ts";
import { settingCodec } from "@zotlit/plugin-shell/obsidian/setting-tab/controls.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import { citationTemplateOf } from "./note-feature/citation-template.ts";
import { layerNoteFeatureNotices } from "./note-feature/notices.ts";
import { layerNoteFeature, NoteFeature } from "./note-feature/service.ts";
import { noteImportPageItems } from "./note-import/settings-page.ts";
import { literatureNoteItems } from "./profile/main-page-rows.ts";
import { layerProfileStyles } from "./profile/profile-styles.ts";
import { Profile } from "./profile/service.ts";
import {
  isProfileControlKey,
  profileControlValue,
  setProfileControlValue,
} from "./profile/setting-controls.ts";
import { profileSettings } from "./profile/settings.ts";
import { layerCitationTemplateActions } from "./template/actions.ts";
import { layerTemplate, Template } from "./template/service.ts";
import {
  AUTO_TRIM_KEYS,
  citationTextItems,
  decodeAutoTrim,
  encodeAutoTrim,
  templateEngineGroup,
} from "./template/settings-rows.ts";

import { noteImportSettings } from "#core/note-import/settings.ts";
import { ItemMatchQuery } from "#core/profile-selection/item-matches.ts";
import { templateSettings } from "#core/template/settings.ts";

export const notes = defineFeature({
  name: "notes",
  settings: [profileSettings, templateSettings, noteImportSettings],
  services: [
    serviceGroup(
      "Template",
      { provides: [Template], requires: [] },
      layerTemplate,
    ),
    serviceGroup(
      "ProfileStyles",
      { provides: [ProfileStyles], requires: [Profile] },
      layerProfileStyles,
    ),
    serviceGroup(
      "NoteFeature",
      {
        provides: [NoteFeature],
        requires: [
          AttachmentImport,
          ExcerptPreparation,
          ItemMatchQuery,
          NoteIndex,
          Profile,
          Template,
          ZoteroPref,
          ZoteroReads,
        ],
      },
      layerNoteFeature,
    ),
  ],
  registrations: [
    registration("NoteFeatureNotices", layerNoteFeatureNotices),
    registration("CitationTemplateActions", layerCitationTemplateActions),
  ],
  settingTab: {
    entries: {
      "literature-notes": (ctx) => literatureNoteItems(ctx),
      "note-import": (ctx) => [
        {
          type: "page",
          id: "settings_page_note_import",
          name: m.settings_page_note_import(),
          desc: m.settings_page_note_import_desc(),
          items: noteImportPageItems(ctx),
        },
      ],
    },
    slots: {
      [advancedPageSlots.templateEngine]: (ctx) => [templateEngineGroup(ctx)],
      [citationsPageSlots.citationText]: (ctx) => citationTextItems(ctx),
    },
    controls: [
      {
        claims: isProfileControlKey,
        read: (key) => profileControlValue(key as never),
        write: (key, value) => setProfileControlValue(key as never, value),
      },
      settingCodec(
        (key) => AUTO_TRIM_KEYS.has(key as SettingsKey),
        encodeAutoTrim,
        decodeAutoTrim,
      ),
    ],
    rebuild: [
      Effect.map(PluginSettings, (settings) =>
        settings.changes.pipe(
          Stream.map((current) => current["note.template-conversion-pending"]),
          Stream.changes,
          Stream.drop(1),
        ),
      ),
    ],
  },
  handles: ({ read }) => ({ template: read(Template), profile: read(Profile) }),
  onload: ({ plugin, app, bridge, read }) => {
    registerCitationSuggest(plugin, {
      app,
      workspace: read(Workspace),
      lookup: bindItemLookup(bridge, read(ItemLookup)),
      citationTemplate: citationTemplateOf(
        bridge,
        read(Effect.context<Template | Profile | CitationParse>()),
      ),
      settings: read(PluginSettings),
      bridge,
      citationLookup: read(CitationLookup),
      citationIndex: read(CitationIndex),
      useLedger: read(UseLedger),
    });
  },
});
