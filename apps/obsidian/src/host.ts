import { RELEASE_REPOSITORY } from "@zotlit/config/repositories";
import { catalog } from "@zotlit/plugin-messages/catalog.ts";
import { runtime } from "@zotlit/plugin-messages/runtime.ts";
import type { Settings } from "@zotlit/plugin-services/core/settings/schema.ts";
import { defineHost } from "@zotlit/plugin-shell/obsidian/compose.ts";
import type { ComposedSettings } from "@zotlit/plugin-shell/obsidian/feature.ts";

import { features } from "./features.ts";
import type { mobileFeatures } from "./obsidian/mobile/features.ts";
import { withHost } from "./obsidian/settings/layer.ts";

export const host = defineHost({
  features,
  settings: withHost({}),
  languagePack: {
    catalog,
    runtime,
    namespace: "zotlit",
    repository: RELEASE_REPOSITORY,
  },
  settingTab: {
    top: ["resources", "account", "literature-notes"],
    pages: [
      // First, because it extends the default Profile controls on the top page.
      "profiles",
      "note-import",
      "citations",
      "zotero",
      "attachments",
      "reader",
      "local-mcp",
      "advanced",
    ],
  },
  fileMenu: [
    "attachment-open",
    "pdf-note",
    "template-workbench",
    "note-feature",
    "citation-presentation",
    "annotation-history",
    "indexed-key",
    "show-in-library",
    "explorer",
    "query-file",
  ],
  folderMenu: ["query-file"],
});

type Expect<T extends true> = T;
type Equals<A, B> = [A, B] extends [B, A] ? true : false;
type _Composed = Expect<Equals<ComposedSettings<typeof features>, Settings>>;
type _MobileComposed = Expect<
  Equals<ComposedSettings<typeof mobileFeatures>, Settings>
>;
