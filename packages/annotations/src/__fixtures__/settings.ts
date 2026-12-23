import { attachmentSettings } from "@zotlit/plugin-services/core/attachment-import/settings.ts";
import { databaseSettings } from "@zotlit/plugin-services/core/database/settings.ts";
import { itemLookupSettings } from "@zotlit/plugin-services/core/item-lookup/settings.ts";
import { libraryScopeSettings } from "@zotlit/plugin-services/core/library-scope/settings.ts";
import { serverSettings } from "@zotlit/plugin-services/core/local-server/settings.ts";
import { logSettings } from "@zotlit/plugin-services/core/log/settings.ts";
import type { Settings } from "@zotlit/plugin-services/core/settings/schema.ts";

import { readerSettings } from "#obsidian/pdf-annotation-editor/settings.ts";
import { pdfTextSettings } from "#obsidian/pdf-text/settings.ts";

export const defaults = Object.freeze({
  ...logSettings.defaults,
  ...itemLookupSettings.defaults,
  ...serverSettings.defaults,
  ...databaseSettings.defaults,
  ...libraryScopeSettings.defaults,
  ...pdfTextSettings.defaults,
  ...attachmentSettings.defaults,
  ...readerSettings.defaults,
}) as Readonly<Settings>;
