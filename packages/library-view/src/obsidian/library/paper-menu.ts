import { Effect, Layer } from "effect";

import { TargetOpener } from "@zotlit/annotations/obsidian/attachment-open/open-target.ts";
import type { CitationParse } from "@zotlit/citations/obsidian/citation-parse/service.ts";
import { citationTemplateOf } from "@zotlit/notes/obsidian/note-feature/citation-template.ts";
import type { Profile } from "@zotlit/notes/obsidian/profile/service.ts";
import type { Template } from "@zotlit/notes/obsidian/template/service.ts";
import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import {
  Workspace,
  workspaceTrigger,
} from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { scopedBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { LiteratureNoteNavigation } from "@zotlit/query-views/obsidian/query-view/note-ports.ts";
import { PaperMenu } from "@zotlit/query-views/obsidian/search-view/paper-menu.ts";

import { LibraryViewHost } from "./host-port.ts";
import { itemActions } from "./item-actions.ts";
import { rowMenu } from "./row-menu.ts";

/** The menu of a paper in the Search View is the menu of a row of the Library View. */
export const layerPaperMenu = Layer.effect(
  PaperMenu,
  Effect.gen(function* () {
    const app = yield* ObsidianApp;
    const workspace = yield* Workspace;
    const navigation = yield* LiteratureNoteNavigation;
    const opener = yield* TargetOpener;
    const { opens } = yield* LibraryViewHost;
    const bridge = yield* scopedBridge;
    const templates = yield* Effect.context<
      Template | Profile | CitationParse
    >();
    const citationTemplate = citationTemplateOf(bridge, templates);
    const trigger = workspaceTrigger(workspace, bridge.runSync);
    return PaperMenu.of({
      menu: Effect.fn("PaperMenu.menu")((paper, host) =>
        Effect.sync(() =>
          rowMenu(
            {
              actions: itemActions({
                navigation,
                registry: host.registry,
                app,
                citationTemplate,
                opener,
                opens,
              }),
              literatureNotes: host.literatureNotes,
              workspace: trigger,
            },
            paper,
          ),
        ),
      ),
    });
  }),
);
