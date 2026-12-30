import { Effect, Option } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { TargetOpener } from "@zotlit/annotations/obsidian/attachment-open/open-target.ts";
import { PdfTextReading } from "@zotlit/annotations/obsidian/pdf-text/service.ts";
import { citationsPageSlots } from "@zotlit/citations/obsidian/citation-index/settings-page.ts";
import { ItemMatchQuery } from "@zotlit/notes/core/profile-selection/item-matches.ts";
import { NoteFeature } from "@zotlit/notes/obsidian/note-feature/service.ts";
import { MetadataCache } from "@zotlit/obsidian-kit/obsidian-metadata-cache.ts";
import { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import { revealSetting } from "@zotlit/obsidian-kit/open-settings.ts";
import { ViewRegistry } from "@zotlit/obsidian-kit/view-atoms.ts";
import {
  defineFeature,
  serviceGroup,
} from "@zotlit/plugin-shell/obsidian/feature.ts";
import type { FeatureContext } from "@zotlit/plugin-shell/obsidian/feature.ts";

import { annotationTriggerItems } from "./annotation-suggest/settings-row.ts";
import { layerItemMatchQuery } from "./item-query/item-matches.ts";
import { mcpSettings } from "./item-query/mcp-settings.ts";
import { QueryService } from "./item-query/service.ts";
import { registerQueryBlock } from "./query-view/block.ts";
import { QueryCardFocus } from "./query-view/card-focus.ts";
import { whenNear } from "./query-view/note-host.ts";
import { layerNoteReplacedKeys } from "./query-view/note-port-layers.ts";
import {
  LiteratureNoteNavigation,
  NoteReplacedKeys,
} from "./query-view/note-ports.ts";
import { QueryFiles } from "./query-view/query-files.ts";
import {
  queryFileFileMenu,
  queryFileFolderMenu,
  registerQueryFileView,
} from "./query-view/register.ts";
import { literatureNotes } from "./query-view/table-notes.ts";
import type { QueryViewDeps } from "./query-view/view.tsx";
import { PaperMenu } from "./search-view/paper-menu.ts";
import { pdfSearch } from "./search-view/pdf-search.ts";
import { registerSearchView } from "./search-view/view.tsx";

function queryViewDeps(
  ctx: FeatureContext,
): QueryViewDeps & { readonly cardFocus: QueryCardFocus } {
  const { plugin, app, manifest, runtime, read } = ctx;
  const registry = read(ViewRegistry);
  return {
    registry,
    runtime,
    app,
    cardFocus: new QueryCardFocus(app),
    nearScreen: whenNear,
    literatureNotes: literatureNotes({
      registry,
      app,
      navigation: read(LiteratureNoteNavigation),
      bridge: ctx.bridge,
      vault: read(Vault),
      metadata: read(MetadataCache),
    }),
    opener: read(TargetOpener),
    files: new QueryFiles(plugin),
    pdfTexts: pdfTextsAtom(ctx),
    openSetting: (row) => revealSetting(app, manifest.id, row),
  };
}

const pdfTextsAtom = ({ read }: FeatureContext) =>
  Option.match(read(Effect.serviceOption(PdfTextReading)), {
    onNone: () => Atom.make(null),
    onSome: ({ changes }) =>
      Atom.map(Atom.make(changes), (result) =>
        Option.getOrNull(AsyncResult.value(result)),
      ),
  });

export const queryViews = defineFeature({
  name: "query views",
  settings: [mcpSettings],
  services: [
    serviceGroup(
      "ItemMatchQuery",
      { provides: [ItemMatchQuery], requires: [QueryService] },
      layerItemMatchQuery,
    ),
    serviceGroup(
      "NoteReplacedKeys",
      { provides: [NoteReplacedKeys], requires: [NoteFeature] },
      layerNoteReplacedKeys,
    ),
  ],
  settingTab: {
    slots: {
      [citationsPageSlots.suggestions]: () => annotationTriggerItems(),
    },
  },
  handles: (ctx) => ({ queryViewDeps: queryViewDeps(ctx) }),
  onload: (ctx) => {
    const { plugin, app, bridge, read } = ctx;
    const { queryViewDeps: deps } = ctx.handlesOf(queryViews);
    registerQueryFileView(plugin, deps);
    registerQueryBlock(plugin, deps);
    const menus = read(PaperMenu);
    const menuHost = {
      registry: deps.registry,
      literatureNotes: deps.literatureNotes,
    };
    registerSearchView(plugin, {
      registry: deps.registry,
      opener: read(TargetOpener),
      navigation: read(LiteratureNoteNavigation),
      paperMenu: (paper) => bridge.runSync(menus.menu(paper, menuHost)),
      openSetting: deps.openSetting,
      pdfs: read(pdfSearch(deps.pdfTexts)),
    });
    return {
      fileMenu: { "query-file": queryFileFileMenu(app) },
      folderMenu: { "query-file": queryFileFolderMenu(app) },
    };
  },
});
