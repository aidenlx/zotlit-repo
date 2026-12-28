import type { Scope } from "effect";
import { Effect } from "effect";
import type { App } from "obsidian";

import { obsidianAttachmentReader } from "@zotlit/annotations/desktop/attachment-open/obsidian-reader.ts";
import { fileMd5 } from "@zotlit/annotations/desktop/pdf-text/file-md5.ts";
import type { TargetReader } from "@zotlit/annotations/obsidian/attachment-open/open-target.ts";
import type { ReaderOpenFailed } from "@zotlit/annotations/obsidian/pdf-reader/service.ts";
import { ZotlitPdfReader } from "@zotlit/annotations/obsidian/pdf-reader/service.ts";
import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import type { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import type { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import { activateAnnotView } from "./register.ts";
import { ANNOT_VIEW_TYPE } from "./view.tsx";

import { SEARCH_VIEW_TYPE } from "#obsidian/search-view/view.tsx";

function hidesSearch({ workspace }: App): boolean {
  const [annotations] = workspace.getLeavesOfType(ANNOT_VIEW_TYPE);
  return workspace
    .getLeavesOfType(SEARCH_VIEW_TYPE)
    .some(
      (search) =>
        search.view.containerEl.isShown() &&
        (annotations
          ? search.parent === annotations.parent
          : search.getRoot() === workspace.rightSplit),
    );
}

export const pdfReader: Effect.Effect<
  TargetReader<ReaderOpenFailed>,
  never,
  | ObsidianApp
  | PluginSettings
  | ZotlitPdfReader
  | Vault
  | ZoteroReads
  | Scope.Scope
> = Effect.gen(function* () {
  const app = yield* ObsidianApp;
  const settings = yield* PluginSettings;
  const reader = yield* ZotlitPdfReader;
  return yield* obsidianAttachmentReader({
    open: (file, options) => reader.open(file, options),
    md5Of: fileMd5,
    onOpened: Effect.flatMap(settings.current, (current) =>
      current["reader.focus-annot-view"] && !hidesSearch(app)
        ? Effect.sync(() => void activateAnnotView(app))
        : Effect.void,
    ),
  });
});
