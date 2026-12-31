import { Effect, Stream } from "effect";

import { TargetOpener } from "@zotlit/annotations/obsidian/attachment-open/open-target.ts";
import { CitationParse } from "@zotlit/citations/obsidian/citation-parse/service.ts";
import { citationTemplateOf } from "@zotlit/notes/obsidian/note-feature/citation-template.ts";
import { Profile } from "@zotlit/notes/obsidian/profile/service.ts";
import { Template } from "@zotlit/notes/obsidian/template/service.ts";
import {
  openSettingsTab,
  revealSetting,
} from "@zotlit/obsidian-kit/open-settings.ts";
import { ShowInLibrary } from "@zotlit/obsidian-kit/show-in-library.ts";
import { ViewRegistry } from "@zotlit/obsidian-kit/view-atoms.ts";
import { bindItemLookup } from "@zotlit/plugin-services/obsidian/item-lookup/handle.ts";
import { ItemLookup } from "@zotlit/plugin-services/obsidian/item-lookup/service.ts";
import { ONLINE_KEY_ROW_ID } from "@zotlit/plugin-services/obsidian/library-source/settings-rows.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import {
  defineFeature,
  registration,
  serviceGroup,
} from "@zotlit/plugin-shell/obsidian/feature.ts";
import { advancedPageSlots } from "@zotlit/plugin-shell/obsidian/setting-pages/advanced.ts";
import { AnnotationViewLink } from "@zotlit/query-views/obsidian/annot-view/annotation-view-link.ts";
import { queryViews } from "@zotlit/query-views/obsidian/feature.ts";
import { LiteratureNoteNavigation } from "@zotlit/query-views/obsidian/query-view/note-ports.ts";
import { PaperMenu } from "@zotlit/query-views/obsidian/search-view/paper-menu.ts";

import { LibraryViewHost } from "./library/host-port.ts";
import { itemActions } from "./library/item-actions.ts";
import { layerPaperMenu } from "./library/paper-menu.ts";
import { layerShowInLibrary, registerLibraryView } from "./library/register.ts";
import {
  layerShowInLibraryActions,
  showInLibraryFileMenu,
} from "./library/show-in-library-actions.ts";
import { showInLibraryLink } from "./library/show-in-library-link.ts";
import { registerQuickSwitch } from "./quick-switch/register.ts";
import { layerReleaseActions } from "./release/actions.ts";
import { updateNoticesItem } from "./release/settings-row.ts";
import { supportGroup } from "./welcome/settings-support.ts";

import { librarySettings } from "#core/library/settings.ts";
import { releaseSettings } from "#core/release/settings.ts";
import { welcomeSettings } from "#core/welcome/settings.ts";

export const libraryView = defineFeature({
  name: "library view",
  settings: [librarySettings, welcomeSettings, releaseSettings],
  services: [
    serviceGroup(
      "ShowInLibrary",
      { provides: [ShowInLibrary] },
      layerShowInLibrary,
    ),
    serviceGroup(
      "PaperMenu",
      {
        provides: [PaperMenu],
        requires: [
          LiteratureNoteNavigation,
          TargetOpener,
          LibraryViewHost,
          Template,
          Profile,
          CitationParse,
        ],
      },
      layerPaperMenu,
    ),
  ],
  registrations: [
    registration("ReleaseActions", layerReleaseActions),
    registration("ShowInLibraryActions", layerShowInLibraryActions),
  ],
  protocol: [showInLibraryLink],
  settingTab: {
    entries: { support: () => [supportGroup()] },
    slots: { [advancedPageSlots.general]: () => [updateNoticesItem()] },
    rebuild: [
      Effect.map(PluginSettings, (settings) =>
        settings.changes.pipe(
          Stream.map((current) => current["release.migration-pending"]),
          Stream.changes,
          Stream.drop(1),
        ),
      ),
    ],
  },
  handles: ({ read }) => ({ showInLibrary: read(ShowInLibrary) }),
  onload: (ctx) => {
    const { plugin, app, manifest, bridge, read } = ctx;
    const registry = read(ViewRegistry);
    const { welcome, recovery, onDevice, opens, sync } = read(LibraryViewHost);
    const navigation = read(LiteratureNoteNavigation);
    const opener = read(TargetOpener);
    const { queryViewDeps } = ctx.handlesOf(queryViews);
    registerLibraryView(plugin, {
      ...queryViewDeps,
      annotationView: read(AnnotationViewLink),
      welcome,
      onDevice,
      sync,
      setupActions: {
        recovery,
        openSettings: () =>
          openSettingsTab(app, manifest.id, ["settings_page_zotero"]),
        openKeySetting: () =>
          revealSetting(app, manifest.id, ONLINE_KEY_ROW_ID),
      },
      items: itemActions({
        navigation,
        registry,
        app,
        citationTemplate: citationTemplateOf(
          bridge,
          read(Effect.context<Template | Profile | CitationParse>()),
        ),
        opener,
        opens,
      }),
    });
    registerQuickSwitch(plugin, {
      app,
      lookup: bindItemLookup(bridge, read(ItemLookup)),
      settings: read(PluginSettings),
      bridge,
      registry,
      navigation,
      opener,
      opens,
    });
    const show = read(ShowInLibrary);
    return {
      fileMenu: {
        "show-in-library": showInLibraryFileMenu((indexedKey) =>
          bridge.runAndForget(show.show(indexedKey)),
        ),
      },
    };
  },
});
