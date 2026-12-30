import { Effect, FileSystem } from "effect";

import { AnnotationRepository } from "@zotlit/annotations/obsidian/annotation-repository/service.ts";
import { ExcerptDisplays } from "@zotlit/annotations/obsidian/excerpt-image/display.ts";
import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { ObsidianEnv } from "@zotlit/obsidian-kit/obsidian-env.ts";
import { MetadataCache } from "@zotlit/obsidian-kit/obsidian-metadata-cache.ts";
import { VaultDisk } from "@zotlit/obsidian-kit/obsidian-vault-disk.ts";
import { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { ShowInLibrary } from "@zotlit/obsidian-kit/show-in-library.ts";
import { ViewRegistry } from "@zotlit/obsidian-kit/view-atoms.ts";
import { QueryClients } from "@zotlit/plugin-services/core/query-client/service.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import { LibraryScope } from "@zotlit/plugin-services/obsidian/library-scope/service.ts";
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import {
  extendFeature,
  registration,
  serviceGroup,
} from "@zotlit/plugin-shell/obsidian/feature.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import { layerAnnotationPopover } from "./annotation-popover/layer.tsx";
import { layerCitationPopover } from "./citation-popover/layer.tsx";
import {
  citationPresentationFileMenu,
  registerCitationPresentation,
} from "./citation-presentation/register.ts";
import { openPandocExportModal } from "./pandoc-export/modal.ts";
import type { PandocExportServices } from "./pandoc-export/register.ts";
import { registerPandocExport } from "./pandoc-export/register.ts";
import { layerInstalledCitationStyles } from "./pandoc/citation-styles-layer.ts";
import { pandocIntegrationDefinition } from "./pandoc/integration-settings-row.ts";
import { layerPandocResolve } from "./pandoc/register.ts";
import { registerReferencesView } from "./references/register.ts";

import { AnnotationPopover } from "#obsidian/annotation-popover/service.ts";
import { CitationEngine } from "#obsidian/citation-engine/service.ts";
import { CitationLookup } from "#obsidian/citation-index/lookup-service.ts";
import { CitationIndex } from "#obsidian/citation-index/service.ts";
import { citationsPageSlots } from "#obsidian/citation-index/settings-page.ts";
import { CitationPopover } from "#obsidian/citation-popover/service.ts";
import { CitationText } from "#obsidian/citation-text/service.ts";
import { registerCitedByView } from "#obsidian/cited-by/register.ts";
import { citations as obsidianCitations } from "#obsidian/feature.ts";
import { CitationStyles } from "#obsidian/pandoc/citation-styles.ts";
import { ProfileStyles } from "#obsidian/pandoc/profile-styles.ts";
import { layerBibliographyRender } from "#obsidian/pandoc/render-cache-layer.ts";
import { BibliographyRender } from "#obsidian/pandoc/render-cache.ts";

export const citations = extendFeature(obsidianCitations, {
  services: [
    serviceGroup(
      "CitationStyles",
      {
        provides: [CitationStyles],
        requires: [FileSystem.FileSystem, LibrarySource, ZoteroPref],
      },
      layerInstalledCitationStyles,
    ),
    serviceGroup(
      "BibliographyRender",
      {
        provides: [BibliographyRender],
        requires: [
          CitationEngine,
          CitationStyles,
          ProfileStyles,
          QueryClients,
          ZoteroReads,
        ],
      },
      layerBibliographyRender,
    ),
    serviceGroup(
      "CitationPopover",
      {
        provides: [CitationPopover],
        requires: [
          BibliographyRender,
          CitationIndex,
          CitationLookup,
          CitationText,
          LibraryScope,
          ProfileStyles,
          ShowInLibrary,
          ZoteroReads,
        ],
      },
      layerCitationPopover,
    ),
    serviceGroup(
      "AnnotationPopover",
      {
        provides: [AnnotationPopover],
        requires: [
          CitationPopover,
          AnnotationRepository,
          ExcerptDisplays,
          ZoteroPref,
          ZoteroReads,
        ],
      },
      layerAnnotationPopover,
    ),
  ],
  registrations: [registration("PandocResolve", layerPandocResolve)],
  settingTab: {
    slots: {
      [citationsPageSlots.nativePandoc]: (ctx) => [
        pandocIntegrationDefinition(ctx),
      ],
    },
  },
  handles: ({ read }) => ({
    pandocExportContext: read(Effect.context<PandocExportServices>()),
    citationPopover: read(CitationPopover),
    annotationPopover: read(AnnotationPopover),
  }),
  onload: ({ plugin, app, bridge, read }) => {
    const registry = read(ViewRegistry);
    registerReferencesView(plugin, { app, registry });
    registerCitedByView(plugin, { app, registry });
    const workspace = read(Workspace);
    registerPandocExport(plugin, {
      app,
      vault: {
        basePath: read(VaultDisk).basePath,
        vaultName: read(ObsidianEnv).vaultName,
      },
      workspace,
      context: read(Effect.context<PandocExportServices>()),
      bridge,
      openModal: openPandocExportModal,
    });
    const presentation = {
      workspace,
      metadataCache: read(MetadataCache),
      fileSystem: read(FileSystem.FileSystem),
      app,
      zoteroPref: read(ZoteroPref),
      notifier: read(Notifier),
      settings: read(PluginSettings),
      profiles: read(ProfileStyles),
      bridge,
    };
    registerCitationPresentation(plugin, presentation);
    return {
      fileMenu: {
        "citation-presentation": citationPresentationFileMenu(presentation),
      },
    };
  },
});
